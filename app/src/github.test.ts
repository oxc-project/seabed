import { exportPKCS8, generateKeyPair, decodeJwt } from "jose";
import { describe, expect, it } from "vite-plus/test";
import { COMMENT_CLAIM_MS, GitHubApp, decideCommentAction, normalizePrivateKey } from "./github";

describe("decideCommentAction", () => {
  const now = 1_000_000;

  it("creates the comment when this consumer claimed the row", () => {
    expect(decideCommentAction({ commentId: null, claimedAt: now }, true, now)).toBe("create");
  });

  it("updates an existing comment", () => {
    expect(decideCommentAction({ commentId: 7, claimedAt: 0 }, false, now)).toBe("update");
  });

  it("waits while another consumer creates the comment", () => {
    expect(decideCommentAction({ commentId: null, claimedAt: now - COMMENT_CLAIM_MS + 1 }, false, now)).toBe("wait");
  });

  it("takes over a stale claim", () => {
    expect(decideCommentAction({ commentId: null, claimedAt: now - COMMENT_CLAIM_MS }, false, now)).toBe("take-over");
  });
});

describe("normalizePrivateKey", () => {
  const pem = "-----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY-----";

  it("accepts a PEM, a base64 PEM, or escaped newlines", () => {
    expect(normalizePrivateKey(pem)).toBe(pem);
    expect(normalizePrivateKey(btoa(pem))).toBe(pem);
    expect(normalizePrivateKey(pem.replaceAll("\n", "\\n"))).toBe(pem);
  });

  it("explains how to convert a PKCS#1 key", () => {
    expect(() => normalizePrivateKey("-----BEGIN RSA PRIVATE KEY-----\nMIIB\n-----END RSA PRIVATE KEY-----")).toThrow(
      /openssl pkcs8/,
    );
  });
});

describe("GitHubApp", () => {
  it("authenticates as the repository's installation and caches the token", async () => {
    const { privateKey } = await generateKeyPair("RS256", { extractable: true });
    const calls: { method: string; url: string; authorization: string; body?: string }[] = [];
    const fetchStub: typeof fetch = async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      calls.push({
        method: init?.method ?? "GET",
        url,
        authorization: headers.get("Authorization") ?? "",
        body: init?.body as string | undefined,
      });
      if (url.endsWith("/repos/oxc-project/oxc/installation")) return Response.json({ id: 99 });
      if (url.endsWith("/app/installations/99/access_tokens")) {
        return Response.json({ token: "ghs_test", expires_at: new Date(Date.now() + 3_600_000).toISOString() });
      }
      if (url.includes("/commits?")) return Response.json([{ sha: "a" }, { sha: "b" }]);
      if (url.endsWith("/issues/5/comments")) return Response.json({ id: 1234 }, { status: 201 });
      return new Response("not found", { status: 404 });
    };

    const app = new GitHubApp({ appId: "42", privateKey: await exportPKCS8(privateKey) }, fetchStub);
    expect(await app.commitsFrom("oxc-project/oxc", "a".repeat(40), 100)).toEqual(["a", "b"]);
    expect(await app.createComment("oxc-project/oxc", 5, "hello")).toBe(1234);

    const [installation, accessToken, commits, comment] = calls;
    expect(installation.authorization).toMatch(/^Bearer /);
    expect(decodeJwt(installation.authorization.slice("Bearer ".length)).iss).toBe("42");
    expect(accessToken.method).toBe("POST");
    expect(commits.authorization).toBe("token ghs_test");
    expect(comment).toMatchObject({ method: "POST", authorization: "token ghs_test", body: '{"body":"hello"}' });
    // The installation token is reused for the second request.
    expect(calls).toHaveLength(4);
  });
});
