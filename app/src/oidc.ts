import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { z } from "zod";
import { memberOrgs } from "./access";
import { repositorySchema, shaSchema } from "./upload";

export const GITHUB_OIDC_ISSUER = "https://token.actions.githubusercontent.com";
export const OIDC_AUDIENCE = "seabed";

const githubKeys = createRemoteJWKSet(new URL(`${GITHUB_OIDC_ISSUER}/.well-known/jwks`));

/** The upload's origin, taken only from GitHub's signed claims. */
export interface UploadIdentity {
  repository: string;
  owner: string;
  sha: string;
  ref: string;
  event: string;
  runId: string;
  runAttempt: number;
  prNumber: number | null;
}

export class UploadAuthError extends Error {
  constructor(
    message: string,
    readonly status: 401 | 403,
  ) {
    super(message);
  }
}

const claimsSchema = z.object({
  repository: repositorySchema,
  repository_owner: z.string().min(1),
  sha: shaSchema,
  ref: z.string().min(1),
  event_name: z.string().min(1),
  run_id: z.string().regex(/^\d+$/),
  run_attempt: z.string().regex(/^\d+$/),
});

export function bearerToken(header: string | undefined): string | null {
  const match = header?.match(/^Bearer\s+(\S+)$/i);
  return match ? match[1] : null;
}

/** Verifies a request's `Authorization` header, throwing UploadAuthError when it can't upload. */
export async function authenticate(
  authorization: string | undefined,
  allowedOwners: ReadonlySet<string>,
): Promise<UploadIdentity> {
  const token = bearerToken(authorization);
  if (token === null) {
    throw new UploadAuthError("Send a GitHub Actions OIDC token with audience `seabed` as a bearer token", 401);
  }
  return verifyUploadToken(token, { allowedOwners });
}

/** The owners that may upload, lowercased, from a comma-separated list. */
export function parseOwners(value: string): Set<string> {
  return new Set(memberOrgs(value).map((owner) => owner.toLowerCase()));
}

export function pullRequestNumber(ref: string): number | null {
  const match = ref.match(/^refs\/pull\/(\d+)\/merge$/);
  return match ? Number(match[1]) : null;
}

export async function verifyUploadToken(
  token: string,
  options: { allowedOwners: ReadonlySet<string>; keys?: JWTVerifyGetKey },
): Promise<UploadIdentity> {
  let payload: unknown;
  try {
    ({ payload } = await jwtVerify(token, options.keys ?? githubKeys, {
      issuer: GITHUB_OIDC_ISSUER,
      audience: OIDC_AUDIENCE,
      algorithms: ["RS256"],
    }));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new UploadAuthError(`Invalid GitHub Actions OIDC token: ${reason}`, 401);
  }

  const claims = claimsSchema.safeParse(payload);
  if (!claims.success) {
    throw new UploadAuthError("The OIDC token is missing GitHub Actions claims", 401);
  }
  const { repository, repository_owner: owner, sha, ref, event_name, run_id, run_attempt } = claims.data;
  if (!options.allowedOwners.has(owner.toLowerCase())) {
    throw new UploadAuthError(`Uploads from ${owner} are not allowed`, 403);
  }
  return {
    repository,
    owner,
    sha,
    ref,
    event: event_name,
    runId: run_id,
    runAttempt: Number(run_attempt),
    prNumber: pullRequestNumber(ref),
  };
}
