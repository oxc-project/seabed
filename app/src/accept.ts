import { logger } from "void/log";
import type { Summary } from "./compare";
import { MAX_ANCESTORS } from "./constants";
import type { UploadIdentity } from "./oidc";
import { gitHubApp, runContext, runUrl, scheduleReports } from "./publish";
import { renderRunReport } from "./report";
import { findRun, loadComparison, saveSummary, upsertMeasurements, upsertRun } from "./runs";
import type { UploadBody } from "./upload";

export interface UploadResult {
  url: string;
  summary: Summary;
  markdown: string;
}

export async function acceptUpload(input: {
  identity: UploadIdentity;
  body: UploadBody;
  origin: string;
  /** Development uploads pass ancestry directly instead of asking GitHub. */
  ancestors?: string[];
}): Promise<UploadResult> {
  const { identity, body, origin } = input;
  const existing = await findRun(identity.repository, identity.sha, body.arch);
  const { baseSha, ancestors } =
    input.ancestors !== undefined
      ? { baseSha: body.base_sha ?? null, ancestors: input.ancestors }
      : // Later shards of the same commit reuse the ancestry the first shard fetched.
        existing !== undefined && existing.ancestors.length > 1
        ? { baseSha: existing.baseSha, ancestors: existing.ancestors }
        : await resolveBase(identity.repository, identity.sha, body.base_sha ?? null);

  const now = Date.now();
  const run = await upsertRun(
    {
      repository: identity.repository,
      sha: identity.sha,
      arch: body.arch,
      event: identity.event,
      ref: identity.ref,
      prNumber: identity.prNumber,
      headSha: body.head_sha ?? null,
      baseSha,
      ancestors,
      githubRunId: identity.runId,
      githubRunAttempt: identity.runAttempt,
    },
    now,
  );
  await upsertMeasurements(run.id, body.benchmarks);

  const comparison = await loadComparison(run);
  await saveSummary(run.id, comparison.summary);
  await scheduleReports(run, now);
  return {
    url: runUrl(origin, run),
    summary: comparison.summary,
    markdown: renderRunReport({ run: runContext(run, origin), comparison }),
  };
}

/**
 * The measured commit's first parent and the base-branch history from it. For a pull request's
 * merge commit, that parent is the base-branch commit GitHub merged into, which can be newer than
 * the event's base. Falls back to the base the upload reported when GitHub can't answer.
 */
async function resolveBase(
  repository: string,
  sha: string,
  reported: string | null,
): Promise<{ baseSha: string | null; ancestors: string[] }> {
  const fallback = { baseSha: reported, ancestors: reported === null ? [] : [reported] };
  const github = gitHubApp();
  if (github === null) return fallback;
  try {
    const [baseSha] = await github.commitParents(repository, sha);
    if (baseSha === undefined) return { baseSha: null, ancestors: [] };
    const commits = await github.commitsFrom(repository, baseSha, MAX_ANCESTORS);
    return { baseSha, ancestors: commits[0] === baseSha ? commits : [baseSha] };
  } catch (error) {
    logger.warn("seabed.ancestors.failed", { repository, sha, error: String(error) });
    return fallback;
  }
}
