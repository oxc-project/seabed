import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, type JWTPayload } from "jose";
import { beforeAll, describe, expect, it } from "vite-plus/test";
import {
  GITHUB_OIDC_ISSUER,
  OIDC_AUDIENCE,
  UploadAuthError,
  authenticate,
  bearerToken,
  parseOwners,
  verifyUploadToken,
} from "./oidc";

const SHA = "c".repeat(40);
const allowedOwners = parseOwners("oxc-project, Other-Org");

let privateKey: CryptoKey;
let keys: ReturnType<typeof createLocalJWKSet>;

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey;
  keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "test", alg: "RS256" }] });
});

const claims: JWTPayload = {
  repository: "oxc-project/oxc",
  repository_owner: "oxc-project",
  sha: SHA,
  ref: "refs/pull/42/merge",
  event_name: "pull_request",
  run_id: "123456",
  run_attempt: "2",
};

function sign(payload: JWTPayload, options: { issuer?: string; audience?: string; expiresIn?: string } = {}) {
  return new SignJWT(payload)
    .setProtectedHeader({ alg: "RS256", kid: "test" })
    .setIssuer(options.issuer ?? GITHUB_OIDC_ISSUER)
    .setAudience(options.audience ?? OIDC_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(options.expiresIn ?? "5m")
    .sign(privateKey);
}

async function rejection(token: Promise<string>): Promise<UploadAuthError> {
  const error = await verifyUploadToken(await token, { allowedOwners, keys }).catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(UploadAuthError);
  return error as UploadAuthError;
}

describe("verifyUploadToken", () => {
  it("returns the identity from signed claims", async () => {
    await expect(verifyUploadToken(await sign(claims), { allowedOwners, keys })).resolves.toEqual({
      repository: "oxc-project/oxc",
      owner: "oxc-project",
      sha: SHA,
      ref: "refs/pull/42/merge",
      event: "pull_request",
      runId: "123456",
      runAttempt: 2,
      prNumber: 42,
    });
  });

  it("has no pull request number for a push", async () => {
    const identity = await verifyUploadToken(await sign({ ...claims, ref: "refs/heads/main", event_name: "push" }), {
      allowedOwners,
      keys,
    });
    expect(identity.prNumber).toBeNull();
  });

  it("matches owners case-insensitively", async () => {
    const token = await sign({ ...claims, repository: "other-org/repo", repository_owner: "other-org" });
    await expect(verifyUploadToken(token, { allowedOwners, keys })).resolves.toMatchObject({ owner: "other-org" });
  });

  it("rejects owners that aren't allowed", async () => {
    const error = await rejection(sign({ ...claims, repository: "fork/oxc", repository_owner: "fork" }));
    expect(error.status).toBe(403);
  });

  it("rejects the wrong audience", async () => {
    expect((await rejection(sign(claims, { audience: "sts.amazonaws.com" }))).status).toBe(401);
  });

  it("rejects the wrong issuer", async () => {
    expect((await rejection(sign(claims, { issuer: "https://example.com" }))).status).toBe(401);
  });

  it("rejects expired tokens", async () => {
    expect((await rejection(sign(claims, { expiresIn: "-1m" }))).status).toBe(401);
  });

  it("rejects tokens signed by another key", async () => {
    const other = await generateKeyPair("RS256");
    const token = new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256", kid: "test" })
      .setIssuer(GITHUB_OIDC_ISSUER)
      .setAudience(OIDC_AUDIENCE)
      .setExpirationTime("5m")
      .sign(other.privateKey);
    expect((await rejection(token)).status).toBe(401);
  });

  it("rejects tokens without GitHub Actions claims", async () => {
    const { sha: _sha, ...withoutSha } = claims;
    expect((await rejection(sign(withoutSha))).message).toMatch(/missing GitHub Actions claims/);
  });
});

describe("authenticate", () => {
  it.each([undefined, "Basic abc"])("rejects the header %s before verifying anything", async (header) => {
    await expect(authenticate(header, allowedOwners)).rejects.toMatchObject({ status: 401 });
  });
});

describe("bearerToken", () => {
  it("extracts the token", () => {
    expect(bearerToken("Bearer abc.def.ghi")).toBe("abc.def.ghi");
    expect(bearerToken("bearer abc")).toBe("abc");
    expect(bearerToken("Basic abc")).toBeNull();
    expect(bearerToken(undefined)).toBeNull();
  });
});
