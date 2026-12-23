import { describe, expect, it } from "vite-plus/test";
import { isPublicPath, memberOrgs, memberProfile, safeNext } from "./access";

describe("isPublicPath", () => {
  it("leaves uploads, the sign-in flow and Void's endpoints open", () => {
    for (const path of [
      "/login",
      "/favicon.svg",
      "/assets/pages-client-BA8LJRFV.js",
      "/api/auth/callback/github",
      "/api/v1/uploads",
      "/api/v1/fork-runs",
      "/__void/queue",
    ]) {
      expect(isPublicPath(path), path).toBe(true);
    }
  });

  it("guards pages and the read API", () => {
    for (const path of [
      "/",
      "/repos/oxc-project/oxc",
      "/api/v1/repos/oxc-project/oxc/runs/abc",
      "/loginx",
      "/__voidx",
    ]) {
      expect(isPublicPath(path), path).toBe(false);
    }
  });
});

describe("safeNext", () => {
  it("keeps paths on this site", () => {
    expect(safeNext("/repos/oxc-project/oxc?arch=amd64")).toBe("/repos/oxc-project/oxc?arch=amd64");
  });

  it("refuses other origins", () => {
    for (const next of [
      null,
      "",
      "https://evil.example",
      "//evil.example",
      "/\\evil.example",
      "/\t/evil.example",
      "/\n/evil.example",
      "/\r\n/evil.example",
    ]) {
      expect(safeNext(next), String(next)).toBe("/");
    }
  });
});

describe("memberOrgs", () => {
  it("splits a comma-separated list", () => {
    expect(memberOrgs(" oxc-project, voidzero-dev ,")).toEqual(["oxc-project", "voidzero-dev"]);
  });
});

describe("memberProfile", () => {
  const profile = { id: 7, login: "octocat", name: null, email: null, avatar_url: "https://avatars/7" };
  const fetchProfile: typeof fetch = async (_input, init) => {
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer gho_user");
    return Response.json(profile);
  };

  it("signs a member in, with a noreply email when GitHub shares none", async () => {
    const checked: string[] = [];
    const result = await memberProfile(
      "gho_user",
      ["other-org", "oxc-project"],
      async (org, login) => {
        checked.push(`${org}/${login}`);
        return org === "oxc-project";
      },
      fetchProfile,
    );
    expect(checked).toEqual(["other-org/octocat", "oxc-project/octocat"]);
    expect(result?.user).toEqual({
      name: "octocat",
      email: "7+octocat@users.noreply.github.com",
      image: "https://avatars/7",
      emailVerified: false,
    });
  });

  it("refuses non-members", async () => {
    expect(await memberProfile("gho_user", ["oxc-project"], async () => false, fetchProfile)).toBeNull();
  });

  it("refuses when membership can't be checked", async () => {
    const failing = async () => {
      throw new Error("Resource not accessible by integration");
    };
    expect(await memberProfile("gho_user", ["oxc-project"], failing, fetchProfile)).toBeNull();
  });

  it("refuses when GitHub rejects the token", async () => {
    const unauthorized: typeof fetch = async () => new Response("Bad credentials", { status: 401 });
    expect(await memberProfile("gho_user", ["oxc-project"], async () => true, unauthorized)).toBeNull();
  });
});
