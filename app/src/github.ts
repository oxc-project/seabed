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
  ) {
    super(message);
  }
}

/** Accepts a PKCS#8 PEM, optionally base64-encoded or with escaped newlines. */
export function normalizePrivateKey(value: string): string {
  let pem = value.trim();
  if (!pem.startsWith("-----BEGIN")) pem = atob(pem).trim();
  pem = pem.replaceAll("\\n", "\n");
  if (pem.includes("BEGIN RSA PRIVATE KEY")) {
    throw new Error(
      "GITHUB_APP_PRIVATE_KEY is a PKCS#1 key. Convert it with: openssl pkcs8 -topk8 -nocrypt -in key.pem -out key.pkcs8.pem",
    );
  }
  if (!pem.includes("BEGIN PRIVATE KEY")) {
    throw new Error("GITHUB_APP_PRIVATE_KEY must be a PEM-encoded PKCS#8 private key");
  }
  return pem;
}

export function readAppConfig(env: {
  GITHUB_APP_ID?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
  GITHUB_API_URL?: string;
}): GitHubAppConfig | null {
  if (!env.GITHUB_APP_ID || !env.GITHUB_APP_PRIVATE_KEY) return null;
  return { appId: env.GITHUB_APP_ID, privateKey: env.GITHUB_APP_PRIVATE_KEY, apiUrl: env.GITHUB_API_URL };
}

interface CachedToken {
  token: string;
  expiresAt: number;
}

/** A GitHub App client that authenticates as the installation on each repository. */
export class GitHubApp {
  private signingKey: Promise<CryptoKey> | null = null;
  private readonly installations = new Map<string, number>();
  private readonly tokens = new Map<number, CachedToken>();

  constructor(
    private readonly config: GitHubAppConfig,
    // Workers reject `fetch` called as a method of another object ("Illegal invocation").
    private readonly fetchImpl: typeof fetch = (input, init) => fetch(input, init),
    private readonly now: () => number = Date.now,
  ) {}

  /** First-parent history isn't available over REST; on a linear main branch this matches it. */
  async commitsFrom(repository: string, sha: string, count: number): Promise<string[]> {
    const commits = await this.request<{ sha: string }[]>(
      repository,
      "GET",
      `/repos/${repository}/commits?sha=${sha}&per_page=${count}`,
    );
    return commits.map((commit) => commit.sha);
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

  async updateComment(repository: string, commentId: number, body: string): Promise<void> {
    await this.request(repository, "PATCH", `/repos/${repository}/issues/comments/${commentId}`, { body });
  }

  async setStatus(
    repository: string,
    sha: string,
    status: { state: string; context: string; description: string; target_url: string },
  ): Promise<void> {
    await this.request(repository, "POST", `/repos/${repository}/statuses/${sha}`, {
      ...status,
      description: status.description.slice(0, 140),
    });
  }

  private async request<T = unknown>(repository: string, method: string, path: string, body?: unknown): Promise<T> {
    const token = await this.installationToken(repository);
    return this.call<T>(method, path, `token ${token}`, body);
  }

  private async call<T>(method: string, path: string, authorization: string, body?: unknown): Promise<T> {
    const api = (this.config.apiUrl ?? "https://api.github.com").replace(/\/$/, "");
    const response = await this.fetchImpl(`${api}${path}`, {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: authorization,
        "User-Agent": USER_AGENT,
        "X-GitHub-Api-Version": "2022-11-28",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) {
      const text = await response.text();
      throw new GitHubError(
        `GitHub ${method} ${path} failed with ${response.status}: ${text.slice(0, 500)}`,
        response.status,
      );
    }
    return (response.status === 204 ? undefined : await response.json()) as T;
  }

  private async installationToken(repository: string): Promise<string> {
    let installation = this.installations.get(repository);
    if (installation === undefined) {
      const found = await this.call<{ id: number }>(
        "GET",
        `/repos/${repository}/installation`,
        `Bearer ${await this.appJwt()}`,
      );
      installation = found.id;
      this.installations.set(repository, installation);
    }

    const cached = this.tokens.get(installation);
    if (cached && cached.expiresAt - this.now() > 5 * 60_000) return cached.token;

    const created = await this.call<{ token: string; expires_at: string }>(
      "POST",
      `/app/installations/${installation}/access_tokens`,
      `Bearer ${await this.appJwt()}`,
    );
    this.tokens.set(installation, { token: created.token, expiresAt: Date.parse(created.expires_at) });
    return created.token;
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
