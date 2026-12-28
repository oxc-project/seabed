import { createPrivateKey, createPublicKey, generateKeyPairSync } from "node:crypto";
import { jwtVerify } from "jose";
import { describe, expect, it } from "vite-plus/test";
import {
  COMMENT_CLAIM_MS,
  GitHubApp,
  GitHubError,
  decideCommentAction,
  isRateLimited,
  normalizePrivateKey,
  tokenPermissions,
  writeStickyComment,
} from "./github";

/** GitHub issues PKCS#1 keys like this one. */
const { privateKey: pkcs1Pem } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
});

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

  it("wraps a PKCS#1 key, as GitHub issues it, in PKCS#8", () => {
    const pkcs8Pem = createPrivateKey(pkcs1Pem).export({ type: "pkcs8", format: "pem" }).toString().trim();
    expect(normalizePrivateKey(pkcs1Pem)).toBe(pkcs8Pem);
    expect(normalizePrivateKey(btoa(pkcs1Pem))).toBe(pkcs8Pem);
  });

  it("rejects other keys", () => {
    expect(() => normalizePrivateKey("-----BEGIN EC PRIVATE KEY-----\nMIIB\n-----END EC PRIVATE KEY-----")).toThrow(
      /RSA private key/,
    );
  });
});

describe("tokenPermissions", () => {
  it("keeps only what Seabed needs, at the lower level", () => {
    expect(
      tokenPermissions({
        actions: "write",
        contents: "write",
        metadata: "read",
        pull_requests: "write",
        workflows: "write",
      }),
    ).toEqual({ actions: "read", contents: "read", metadata: "read", pull_requests: "write" });
    expect(tokenPermissions({ pull_requests: "admin", statuses: "read" })).toEqual({
      pull_requests: "write",
      statuses: "read",
    });
  });
});

describe("GitHubApp", () => {
  function stubGitHub(granted: Record<string, string>) {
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
      if (url.endsWith("/repos/oxc-project/oxc/installation")) return Response.json({ id: 99, permissions: granted });
      if (url.endsWith("/orgs/oxc-project/installation")) return Response.json({ id: 99, permissions: granted });
      if (url.endsWith("/orgs/oxc-project/members/octocat")) return new Response(null, { status: 204 });
      if (url.endsWith("/app/installations/99/access_tokens")) {
        const { permissions } = JSON.parse(init?.body as string) as { permissions: Record<string, string> };
        return Response.json({
          token: "ghs_test",
          expires_at: new Date(Date.now() + 3_600_000).toISOString(),
          permissions,
        });
      }
      if (url.includes("/commits?")) {
        return Response.json([
          { sha: "a", commit: { tree: { sha: "ta" } } },
          { sha: "b", commit: { tree: { sha: "tb" } } },
        ]);
      }
      if (url.includes("/git/commits/")) {
        return Response.json({ tree: { sha: "tree" }, parents: [{ sha: "base" }, { sha: "head" }] });
      }
      if (url.endsWith("/actions/runs/123")) return Response.json({ id: 123, status: "in_progress" });
      if (url.endsWith("/actions/artifacts/9/zip")) {
        return new Response(null, { status: 302, headers: { location: "https://blob.example/artifact?sig=1" } });
      }
      if (url.startsWith("https://blob.example/")) return new Response(new Uint8Array([1, 2, 3]));
      if (url.endsWith("/issues/5/comments")) return Response.json({ id: 1234 }, { status: 201 });
      if (url.includes("/issues/6/comments?")) {
        const page = Number(new URL(url).searchParams.get("page"));
        if (page === 1) {
          return Response.json(
            Array.from({ length: 100 }, (_, i) => ({ id: i, body: i === 3 ? "<!-- m -->\nold" : "chatter" })),
          );
        }
        return Response.json([
          { id: 200, body: "quotes <!-- m --> later" },
          { id: 201, body: "<!-- m -->\nnewer" },
          { id: 202, body: null },
        ]);
      }
      if (url.includes("/statuses/")) return Response.json({}, { status: 201 });
      return new Response("not found", { status: 404 });
    };
    return { calls, app: new GitHubApp({ appId: "42", privateKey: pkcs1Pem }, fetchStub) };
  }

  const status = { state: "success", context: "seabed/amd64", description: "ok", target_url: "https://example.com" };

  it("authenticates as the repository's installation with a narrowed token", async () => {
    const { app, calls } = stubGitHub({
      actions: "write",
      contents: "write",
      metadata: "read",
      pull_requests: "write",
      workflows: "write",
    });
    expect(await app.commitsFrom("oxc-project/oxc", "a".repeat(40), 100)).toEqual([
      { sha: "a", tree: "ta" },
      { sha: "b", tree: "tb" },
    ]);
    expect(await app.createComment("oxc-project/oxc", 5, "hello")).toBe(1234);
    expect(await app.workflowRun("oxc-project/oxc", "123")).toMatchObject({ status: "in_progress" });
    expect(await app.commit("oxc-project/oxc", "c".repeat(40))).toEqual({ tree: "tree", parents: ["base", "head"] });
    // Without statuses:write, the status is skipped rather than failing the report.
    expect(await app.setStatus("oxc-project/oxc", "a".repeat(40), status)).toBe(false);

    const [installation, accessToken, commits, comment] = calls;
    expect(installation.authorization).toMatch(/^Bearer /);
    const jwt = installation.authorization.slice("Bearer ".length);
    const { payload } = await jwtVerify(jwt, createPublicKey(pkcs1Pem));
    expect(payload.iss).toBe("42");
    expect(accessToken.method).toBe("POST");
    expect(JSON.parse(accessToken.body!)).toEqual({
      repositories: ["oxc"],
      permissions: { actions: "read", contents: "read", metadata: "read", pull_requests: "write" },
    });
    expect(commits.authorization).toBe("token ghs_test");
    expect(comment).toMatchObject({ method: "POST", authorization: "token ghs_test", body: '{"body":"hello"}' });
    // The installation token is reused, and no status was posted.
    expect(calls).toHaveLength(6);
  });

  it("downloads an artifact without sending its token to blob storage", async () => {
    const { app, calls } = stubGitHub({ actions: "read", metadata: "read" });
    expect(await app.downloadArtifact("oxc-project/oxc", 9, 3)).toEqual(new Uint8Array([1, 2, 3]));
    const [, , api, blob] = calls;
    expect(api).toMatchObject({ url: "https://api.github.com/repos/oxc-project/oxc/actions/artifacts/9/zip" });
    expect(api.authorization).toBe("token ghs_test");
    expect(blob).toEqual({
      method: "GET",
      url: "https://blob.example/artifact?sig=1",
      authorization: "",
      body: undefined,
    });
    await expect(app.downloadArtifact("oxc-project/oxc", 9, 2)).rejects.toThrow(/larger than 2 bytes/);
  });

  it("checks organization membership with a members-only token", async () => {
    const { app, calls } = stubGitHub({ members: "read" });
    expect(await app.isOrgMember("oxc-project", "octocat")).toBe(true);
    expect(await app.isOrgMember("oxc-project", "stranger")).toBe(false);
    expect(JSON.parse(calls[1].body!)).toEqual({ permissions: { members: "read" } });
    expect(calls[2]).toMatchObject({ authorization: "token ghs_test" });
    // The organization token is reused for the second check.
    expect(calls).toHaveLength(4);
  });

  it("sets commit statuses when the app may", async () => {
    const { app, calls } = stubGitHub({ metadata: "read", pull_requests: "write", statuses: "write" });
    expect(await app.setStatus("oxc-project/oxc", "a".repeat(40), status)).toBe(true);
    expect(JSON.parse(calls[1].body!).permissions).toEqual({
      metadata: "read",
      pull_requests: "write",
      statuses: "write",
    });
    expect(calls[2]).toMatchObject({
      method: "POST",
      url: `https://api.github.com/repos/oxc-project/oxc/statuses/${"a".repeat(40)}`,
    });
  });

  it("finds the newest comment that starts with the marker across pages", async () => {
    const { app, calls } = stubGitHub({ metadata: "read", pull_requests: "write" });
    expect(await app.findComment("oxc-project/oxc", 6, "<!-- m -->")).toBe(201);
    expect(calls.filter((call) => call.url.includes("/issues/6/comments?")).map((call) => call.url)).toEqual([
      "https://api.github.com/repos/oxc-project/oxc/issues/6/comments?per_page=100&page=1",
      "https://api.github.com/repos/oxc-project/oxc/issues/6/comments?per_page=100&page=2",
    ]);
  });
});

describe("writeStickyComment", () => {
  function fakeGitHub(options: { refuse?: Record<number, GitHubError>; existing?: number | null }) {
    const log: string[] = [];
    const github = {
      async updateComment(_repository: string, commentId: number) {
        log.push(`update ${commentId}`);
        const error = options.refuse?.[commentId];
        if (error) throw error;
      },
      async createComment() {
        log.push("create");
        return 99;
      },
      async findComment() {
        log.push("find");
        return options.existing ?? null;
      },
    };
    const write = (knownId: number | null) =>
      writeStickyComment(github, "oxc-project/oxc", 5, "<!-- m -->", "<!-- m -->\nbody", knownId);
    return { log, write };
  }

  it("edits the known comment", async () => {
    const { log, write } = fakeGitHub({});
    expect(await write(7)).toBe(7);
    expect(log).toEqual(["update 7"]);
  });

  it("edits an existing report rather than posting a second one when its ID is unknown", async () => {
    const { log, write } = fakeGitHub({ existing: 8 });
    expect(await write(null)).toBe(8);
    expect(log).toEqual(["find", "update 8"]);
  });

  it("falls back to the report on the pull request when the known comment is gone", async () => {
    const { log, write } = fakeGitHub({ refuse: { 7: new GitHubError("gone", 404) }, existing: 8 });
    expect(await write(7)).toBe(8);
    expect(log).toEqual(["update 7", "find", "update 8"]);
  });

  it("posts a new comment only when no report can be edited", async () => {
    const { log, write } = fakeGitHub({ refuse: { 7: new GitHubError("forbidden", 403) }, existing: 7 });
    expect(await write(7)).toBe(99);
    expect(log).toEqual(["update 7", "find", "create"]);
    expect(await fakeGitHub({}).write(null)).toBe(99);
  });

  it("retries a rate limit instead of posting a duplicate", async () => {
    const { log, write } = fakeGitHub({ refuse: { 7: new GitHubError("slow down", 403, true) } });
    await expect(write(7)).rejects.toThrow("slow down");
    expect(log).toEqual(["update 7"]);
  });
});

describe("isRateLimited", () => {
  const response = (status: number, headers: Record<string, string> = {}) => new Response(null, { status, headers });

  it("recognises an exhausted rate limit", () => {
    expect(isRateLimited(response(403, { "x-ratelimit-remaining": "0" }))).toBe(true);
    expect(isRateLimited(response(429, { "retry-after": "60" }))).toBe(true);
    expect(isRateLimited(response(403, { "retry-after": "60" }))).toBe(true);
  });

  it("treats other refusals as permanent", () => {
    expect(isRateLimited(response(403))).toBe(false);
    expect(isRateLimited(response(403, { "x-ratelimit-remaining": "4999" }))).toBe(false);
    expect(isRateLimited(response(404, { "x-ratelimit-remaining": "0" }))).toBe(false);
  });
});
