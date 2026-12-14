import { logger } from "void/log";
import { queues } from "void/queues";
import type { Summary } from "./compare";
import { MAX_ANCESTORS, type Arch } from "./constants";
import type { UploadIdentity } from "./oidc";
import { gitHubApp, runContext, runUrl } from "./publish";
import { renderRunReport } from "./report";
import {
  findRun,
  loadComparison,
  pullRunsWithBase,
  runsForCommit,
  saveSummary,
  upsertMeasurements,
  upsertRun,
  type Run,
} from "./runs";
import type { UploadBody } from "./upload";

export interface UploadResult {
  url: string;
  summary: Summary;
  markdown: string;
}

/** Pull request runs older than this don't refresh when their baseline arrives. */
const BASELINE_REFRESH_WINDOW_MS = 14 * 24 * 60 * 60_000;

export async function acceptUpload(input: {
  identity: UploadIdentity;
  body: UploadBody;
  origin: string;
  /** Development uploads pass ancestry directly instead of asking GitHub. */
  ancestors?: string[];
}): Promise<UploadResult> {
  const { identity, body, origin } = input;
  const baseSha = body.base_sha ?? null;
  const existing = await findRun(identity.repository, identity.sha, body.arch);
  const ancestors =
    input.ancestors ??
    // Later shards of the same run reuse the ancestry the first shard fetched.
    (existing !== undefined && existing.baseSha === baseSha && existing.ancestors.length > 1
      ? existing.ancestors
      : await resolveAncestors(identity.repository, baseSha));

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
  if (body.publish === false) await saveSummary(run.id, comparison.summary);
  else await enqueueReports(run, now);
  return {
    url: runUrl(origin, run),
    summary: comparison.summary,
    markdown: renderRunReport({ run: runContext(run, origin), comparison }),
  };
}

export interface PublishResult {
  runs: { arch: Arch; url: string }[];
}

/**
 * Reports every run uploaded for a commit, as an upload with `publish` would: the pull request's
 * comment and statuses, or for a base-branch commit, the pull requests waiting on it as a baseline.
 * Returns null when nothing was uploaded for the commit.
 */
export async function publishCommit(input: {
  identity: UploadIdentity;
  origin: string;
}): Promise<PublishResult | null> {
  const { identity, origin } = input;
  const runs = await runsForCommit(identity.repository, identity.sha);
  if (runs.length === 0) return null;
  const now = Date.now();
  await Promise.all(runs.map((run) => enqueueReports(run, now)));
  return { runs: runs.map((run) => ({ arch: run.arch, url: runUrl(origin, run) })) };
}

async function resolveAncestors(repository: string, baseSha: string | null): Promise<string[]> {
  if (baseSha === null) return [];
  const github = gitHubApp();
  if (github === null) return [baseSha];
  try {
    const commits = await github.commitsFrom(repository, baseSha, MAX_ANCESTORS);
    return commits[0] === baseSha ? commits : [baseSha];
  } catch (error) {
    logger.warn("seabed.ancestors.failed", { repository, baseSha, error: String(error) });
    return [baseSha];
  }
}

async function enqueueReports(run: Run, now: number): Promise<void> {
  const runIds = [run.id];
  if (run.prNumber === null) {
    const waiting = await pullRunsWithBase(run.repository, run.sha, run.arch, now - BASELINE_REFRESH_WINDOW_MS);
    runIds.push(...waiting.map((pullRun) => pullRun.id));
  }
  await Promise.all(runIds.map((runId) => queues.report.send({ runId })));
}
