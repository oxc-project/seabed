import { SignJWT, importPKCS8 } from "jose";

const USER_AGENT = "seabed";

export interface GitHubAppConfig {
  appId: string;
  privateKey: string;
  /** Defaults to https://api.github.com. */
  apiUrl?: string;
}

export class GitHubError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** GitHub refused because of a rate limit, which passes, rather than for lack of access. */
    readonly rateLimited = false,
  ) {
    super(message);
  }
}

/** Whether GitHub answered with one of `statuses` for good, rather than because of a rate limit. */
export function isRefusal(error: unknown, statuses: readonly number[]): error is GitHubError {
  return error instanceof GitHubError && !error.rateLimited && statuses.includes(error.status);
}

/** A 403 or 429 that GitHub sent because a rate limit ran out, which a retry can outlast. */
export function isRateLimited(response: Response): boolean {
  if (response.status !== 403 && response.status !== 429) return false;
  return response.headers.get("x-ratelimit-remaining") === "0" || response.headers.has("retry-after");
}

/**
 * Returns the key as a PKCS#8 PEM, which WebCrypto imports. GitHub issues PKCS#1 keys, so those
 * are wrapped. The value may also be base64-encoded or have escaped newlines.
 */
export function normalizePrivateKey(value: string): string {
  let pem = value.trim();
  if (!pem.startsWith("-----BEGIN")) pem = atob(pem).trim();
  pem = pem.replaceAll("\\n", "\n");
  if (pem.includes("-----BEGIN RSA PRIVATE KEY-----")) {
    return encodePem("PRIVATE KEY", pkcs1ToPkcs8(decodePem(pem)));
  }
  if (!pem.includes("-----BEGIN PRIVATE KEY-----")) {
    throw new Error("GITHUB_APP_PRIVATE_KEY must be a PEM-encoded RSA private key");
  }
  return pem;
}

function decodePem(pem: string): Uint8Array {
  const base64 = pem.replace(/-----(BEGIN|END) [A-Z ]+-----/g, "").replace(/\s/g, "");
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

function encodePem(label: string, der: Uint8Array): string {
  const base64 = btoa(String.fromCharCode(...der));
  return `-----BEGIN ${label}-----\n${base64.replace(/.{64}/g, "$&\n").trimEnd()}\n-----END ${label}-----`;
}

// PrivateKeyInfo's version 0 and AlgorithmIdentifier { rsaEncryption, NULL }, DER-encoded.
const PKCS8_RSA_PREFIX = [
  0x02, 0x01, 0x00, 0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00,
];

/** Wraps a PKCS#1 RSAPrivateKey in a PKCS#8 PrivateKeyInfo. */
function pkcs1ToPkcs8(pkcs1: Uint8Array): Uint8Array {
  const octetString = [0x04, ...derLength(pkcs1.length)];
  const contentLength = PKCS8_RSA_PREFIX.length + octetString.length + pkcs1.length;
  return Uint8Array.from([0x30, ...derLength(contentLength), ...PKCS8_RSA_PREFIX, ...octetString, ...pkcs1]);
}

function derLength(length: number): number[] {
  if (length < 0x80) return [length];
  const bytes: number[] = [];
  for (let rest = length; rest > 0; rest = Math.floor(rest / 256)) bytes.unshift(rest % 256);
  return [0x80 | bytes.length, ...bytes];
}

export function readAppConfig(env: {
  GITHUB_APP_ID?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
  GITHUB_API_URL?: string;
}): GitHubAppConfig | null {
  if (!env.GITHUB_APP_ID || !env.GITHUB_APP_PRIVATE_KEY) return null;
  return { appId: env.GITHUB_APP_ID, privateKey: env.GITHUB_APP_PRIVATE_KEY, apiUrl: env.GITHUB_API_URL };
}

type PermissionLevel = "read" | "write" | "admin";
type Permissions = Record<string, PermissionLevel>;

/**
 * Everything Seabed needs. Each installation token is limited to these and to one repository,
 * because a shared app may hold much broader permissions.
 */
const WANTED_PERMISSIONS: Permissions = {
  actions: "read",
  contents: "read",
  metadata: "read",
  pull_requests: "write",
  statuses: "write",
};

const LEVELS: PermissionLevel[] = ["read", "write", "admin"];

/** The wanted permissions the installation grants, at the lower of the two levels. */
export function tokenPermissions(granted: Permissions): Permissions {
  const permissions: Permissions = {};
  for (const [name, wanted] of Object.entries(WANTED_PERMISSIONS)) {
    const level = granted[name];
    if (level === undefined) continue;
    permissions[name] = LEVELS.indexOf(level) < LEVELS.indexOf(wanted) ? level : wanted;
  }
  return permissions;
}

/** The fields of a workflow run that Seabed reads. */
export interface WorkflowRun {
  id: number;
  status: string;
  event: string;
  head_sha: string;
  head_branch: string | null;
  run_attempt: number;
  repository: { full_name: string };
  /** Null when the head repository was deleted. */
  head_repository: { full_name: string } | null;
}

export interface PullRequest {
  number: number;
  state: "open" | "closed";
  head: { sha: string; ref: string; repo: { full_name: string } | null };
  base: { repo: { full_name: string } };
}

export interface Artifact {
  id: number;
  name: string;
  size_in_bytes: number;
  expired: boolean;
  workflow_run?: { id: number } | null;
}

interface CachedToken {
  token: string;
  expiresAt: number;
  permissions: Permissions;
}

/** A GitHub App client that authenticates as the installation on each repository. */
export class GitHubApp {
  private signingKey: Promise<CryptoKey> | null = null;
  private readonly tokens = new Map<string, CachedToken>();

  constructor(
    private readonly config: GitHubAppConfig,
    // Workers reject `fetch` called as a method of another object ("Illegal invocation").
    private readonly fetchImpl: typeof fetch = (input, init) => fetch(input, init),
    private readonly now: () => number = Date.now,
  ) {}

  /** First-parent history isn't available over REST; on a linear main branch this matches it. */
  async commitsFrom(repository: string, sha: string, count: number): Promise<{ sha: string; tree: string }[]> {
    const commits = await this.request<{ sha: string; commit: { tree: { sha: string } } }[]>(
      repository,
      "GET",
      `/repos/${repository}/commits?sha=${sha}&per_page=${count}`,
    );
    return commits.map((commit) => ({ sha: commit.sha, tree: commit.commit.tree.sha }));
  }

  /** The commit's tree and parents, first parent first. */
  async commit(repository: string, sha: string): Promise<{ tree: string; parents: string[] }> {
    const commit = await this.request<{ tree: { sha: string }; parents: { sha: string }[] }>(
      repository,
      "GET",
      `/repos/${repository}/git/commits/${sha}`,
    );
    return { tree: commit.tree.sha, parents: commit.parents.map((parent) => parent.sha) };
  }

  /** The status of a workflow run's latest attempt, such as "in_progress" or "completed". */
  async workflowRunStatus(repository: string, runId: string): Promise<string> {
    return (await this.workflowRun(repository, runId)).status;
  }

  async workflowRun(repository: string, runId: string): Promise<WorkflowRun> {
    return this.request<WorkflowRun>(repository, "GET", `/repos/${repository}/actions/runs/${runId}`);
  }

  async pullRequest(repository: string, number: number): Promise<PullRequest> {
    return this.request<PullRequest>(repository, "GET", `/repos/${repository}/pulls/${number}`);
  }

  /** The run's artifacts, at most the first 100. */
  async runArtifacts(repository: string, runId: string): Promise<Artifact[]> {
    const page = await this.request<{ artifacts: Artifact[] }>(
      repository,
      "GET",
      `/repos/${repository}/actions/runs/${runId}/artifacts?per_page=100`,
    );
    return page.artifacts;
  }

  /**
   * Downloads an artifact's ZIP archive. GitHub redirects to blob storage, which gets no
   * Authorization header. Fails when the archive is larger than `maxBytes`.
   */
  async downloadArtifact(repository: string, artifactId: number, maxBytes: number): Promise<Uint8Array> {
    const { token } = await this.installationToken(repository);
    const path = `/repos/${repository}/actions/artifacts/${artifactId}/zip`;
    const redirect = await this.fetchImpl(`${this.apiUrl()}${path}`, {
      method: "GET",
      redirect: "manual",
      headers: this.headers(`token ${token}`),
    });
    const location = redirect.headers.get("location");
    if (redirect.status < 300 || redirect.status >= 400 || location === null) {
      throw new GitHubError(`GitHub GET ${path} answered ${redirect.status} without a redirect`, redirect.status);
    }
    const response = await this.fetchImpl(location, { headers: { "User-Agent": USER_AGENT } });
    if (!response.ok)
      throw new GitHubError(`Downloading artifact ${artifactId} failed with ${response.status}`, response.status);
    const declared = Number(response.headers.get("content-length") ?? "0");
    if (declared > maxBytes) throw new GitHubError(`Artifact ${artifactId} is larger than ${maxBytes} bytes`, 413);
    const data = new Uint8Array(await response.arrayBuffer());
    if (data.length > maxBytes) throw new GitHubError(`Artifact ${artifactId} is larger than ${maxBytes} bytes`, 413);
    return data;
  }

  async createComment(repository: string, issue: number, body: string): Promise<number> {
    const comment = await this.request<{ id: number }>(
      repository,
      "POST",
      `/repos/${repository}/issues/${issue}/comments`,
      {
        body,
      },
    );
    return comment.id;
  }

  async commentBody(repository: string, commentId: number): Promise<string> {
    const comment = await this.request<{ body?: string | null }>(
      repository,
      "GET",
      `/repos/${repository}/issues/comments/${commentId}`,
    );
    return comment.body ?? "";
  }

  async updateComment(repository: string, commentId: number, body: string): Promise<void> {
    await this.request(repository, "PATCH", `/repos/${repository}/issues/comments/${commentId}`, { body });
  }

  /** The newest comment on the issue whose body starts with `marker`, among its first 1000 comments. */
  async findComment(repository: string, issue: number, marker: string): Promise<number | null> {
    let found: number | null = null;
    for (let page = 1; page <= COMMENT_SEARCH_PAGES; page++) {
      const comments = await this.request<{ id: number; body?: string | null }[]>(
        repository,
        "GET",
        `/repos/${repository}/issues/${issue}/comments?per_page=100&page=${page}`,
      );
      for (const comment of comments) if (comment.body?.startsWith(marker)) found = comment.id;
      if (comments.length < 100) break;
    }
    return found;
  }

  /** Returns false, without calling GitHub, when the app can't write commit statuses. */
  async setStatus(
    repository: string,
    sha: string,
    status: { state: string; context: string; description: string; target_url: string },
  ): Promise<boolean> {
    const { permissions } = await this.installationToken(repository);
    if (permissions.statuses !== "write") return false;
    await this.request(repository, "POST", `/repos/${repository}/statuses/${sha}`, {
      ...status,
      description: status.description.slice(0, 140),
    });
    return true;
  }

  /**
   * Whether the user belongs to the organization, publicly or privately. Needs the app's
   * "Members: read" organization permission; fails when the app lacks it.
   */
  async isOrgMember(org: string, login: string): Promise<boolean> {
    const token = await this.orgMembersToken(org);
    try {
      await this.call("GET", `/orgs/${org}/members/${encodeURIComponent(login)}`, `token ${token}`);
      return true;
    } catch (error) {
      if (error instanceof GitHubError && error.status === 404) return false;
      throw error;
    }
  }

  private async orgMembersToken(org: string): Promise<string> {
    const key = `org:${org}`;
    const cached = this.freshToken(key);
    if (cached) return cached.token;

    const jwt = `Bearer ${await this.appJwt()}`;
    const installation = await this.call<{ id: number }>("GET", `/orgs/${org}/installation`, jwt);
    const created = await this.call<{ token: string; expires_at: string }>(
      "POST",
      `/app/installations/${installation.id}/access_tokens`,
      jwt,
      { permissions: { members: "read" } },
    );
    this.tokens.set(key, {
      token: created.token,
      expiresAt: Date.parse(created.expires_at),
      permissions: { members: "read" },
    });
    return created.token;
  }

  private async request<T = unknown>(repository: string, method: string, path: string, body?: unknown): Promise<T> {
    const { token } = await this.installationToken(repository);
    return this.call<T>(method, path, `token ${token}`, body);
  }

  private apiUrl(): string {
    return (this.config.apiUrl ?? "https://api.github.com").replace(/\/$/, "");
  }

  private headers(authorization: string): Record<string, string> {
    return {
      Accept: "application/vnd.github+json",
      Authorization: authorization,
      "User-Agent": USER_AGENT,
      "X-GitHub-Api-Version": "2022-11-28",
    };
  }

  private async call<T>(method: string, path: string, authorization: string, body?: unknown): Promise<T> {
    const response = await this.fetchImpl(`${this.apiUrl()}${path}`, {
      method,
      headers: {
        ...this.headers(authorization),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) {
      const text = await response.text();
      throw new GitHubError(
        `GitHub ${method} ${path} failed with ${response.status}: ${text.slice(0, 500)}`,
        response.status,
        isRateLimited(response),
      );
    }
    return (response.status === 204 ? undefined : await response.json()) as T;
  }

  /**
   * Looks the installation up again with each new token (hourly), so permission changes apply
   * without a redeploy.
   */
  private async installationToken(repository: string): Promise<CachedToken> {
    const cached = this.freshToken(repository);
    if (cached) return cached;

    const jwt = `Bearer ${await this.appJwt()}`;
    const installation = await this.call<{ id: number; permissions: Permissions }>(
      "GET",
      `/repos/${repository}/installation`,
      jwt,
    );
    const created = await this.call<{ token: string; expires_at: string; permissions?: Permissions }>(
      "POST",
      `/app/installations/${installation.id}/access_tokens`,
      jwt,
      {
        repositories: [repository.slice(repository.indexOf("/") + 1)],
        permissions: tokenPermissions(installation.permissions),
      },
    );
    const token = {
      token: created.token,
      expiresAt: Date.parse(created.expires_at),
      permissions: created.permissions ?? tokenPermissions(installation.permissions),
    };
    this.tokens.set(repository, token);
    return token;
  }

  /** A cached token with more than five minutes left. */
  private freshToken(key: string): CachedToken | undefined {
    const cached = this.tokens.get(key);
    return cached && cached.expiresAt - this.now() > 5 * 60_000 ? cached : undefined;
  }

  private async appJwt(): Promise<string> {
    this.signingKey ??= importPKCS8(normalizePrivateKey(this.config.privateKey), "RS256");
    const now = Math.floor(this.now() / 1000);
    return (
      new SignJWT({})
        .setProtectedHeader({ alg: "RS256" })
        .setIssuer(this.config.appId)
        // GitHub recommends backdating to allow for clock drift and caps lifetime at 10 minutes.
        .setIssuedAt(now - 60)
        .setExpirationTime(now + 9 * 60)
        .sign(await this.signingKey)
    );
  }
}

/** Pages of 100 comments that `findComment` reads before giving up. */
const COMMENT_SEARCH_PAGES = 10;

/**
 * Writes the pull request's single report comment and returns its ID. Edits `knownId` when
 * there is one; otherwise, or when that comment is gone, edits the newest comment that starts with
 * `marker`, such as one whose ID Seabed lost, so a rebase or rerun never stacks a second report.
 * Posts a new comment only when neither can be edited. A rate limit throws, so the report retries
 * later instead of posting a duplicate.
 */
export async function writeStickyComment(
  github: Pick<GitHubApp, "updateComment" | "createComment" | "findComment">,
  repository: string,
  issue: number,
  marker: string,
  body: string,
  knownId: number | null,
  onSkip: (commentId: number, error: GitHubError) => void = () => {},
): Promise<number> {
  const tryUpdate = async (commentId: number): Promise<boolean> => {
    try {
      await github.updateComment(repository, commentId, body);
      return true;
    } catch (error) {
      // The comment was deleted (404) or Seabed may not edit it (403).
      if (!isRefusal(error, [403, 404])) throw error;
      onSkip(commentId, error);
      return false;
    }
  };
  if (knownId !== null && (await tryUpdate(knownId))) return knownId;
  const existing = await github.findComment(repository, issue, marker);
  if (existing !== null && existing !== knownId && (await tryUpdate(existing))) return existing;
  return github.createComment(repository, issue, body);
}

export type CommentAction = "create" | "update" | "wait" | "take-over";

/** How long another consumer may hold the claim to create a pull request's comment. */
export const COMMENT_CLAIM_MS = 60_000;

/**
 * Decides how to publish a pull request comment after trying to claim its row.
 * Shards can finish together, so only the consumer that inserted the row creates the comment.
 */
export function decideCommentAction(
  row: { commentId: number | null; claimedAt: number },
  inserted: boolean,
  now: number,
): CommentAction {
  if (inserted) return "create";
  if (row.commentId !== null) return "update";
  return now - row.claimedAt < COMMENT_CLAIM_MS ? "wait" : "take-over";
}
