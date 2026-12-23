import { logger } from "void/log";
import { summariesOf, type Summary } from "./compare";
import type { Metric } from "./constants";
import { MAX_ANCESTORS } from "./constants";
import type { UploadIdentity } from "./oidc";
import { gitHubApp, runContext, runUrl, scheduleReports } from "./publish";
import { renderRunReport } from "./report";
import {
  clearMeasurements,
  findRun,
  hasTrustedRun,
  loadComparisons,
  saveSummaries,
  upsertMeasurements,
  upsertRun,
} from "./runs";
import type { UploadBody } from "./upload";

/** An upload that Seabed refuses, such as untrusted counts for a commit with trusted ones. */
export class UploadConflictError extends Error {}

export interface UploadResult {
  url: string;
  metric: Metric;
  /** The uploaded metric's summary. */
  summary: Summary;
  markdown: string;
}

export async function acceptUpload(input: {
  identity: UploadIdentity;
  body: UploadBody;
  origin: string;
  /** Development uploads pass ancestry and trees directly instead of asking GitHub. */
  ancestors?: string[];
  trees?: { tree: string | null; baseTree: string | null };
  /** False for counts from a pull request from a fork. Defaults to true. */
  trusted?: boolean;
}): Promise<UploadResult> {
  const { identity, body, origin } = input;
  const trusted = input.trusted ?? true;
  // Untrusted counts never mix with trusted ones: a fork can claim a commit that already has
  // trusted results, such as a merge commit on main whose second parent it reused as its head.
  if (!trusted && (await hasTrustedRun(identity.repository, identity.sha))) {
    throw new UploadConflictError(`${identity.sha} already has trusted results`);
  }
  const existing = await findRun(identity.repository, identity.sha, body.arch);
  // Trusted counts replace whatever a fork uploaded for the same commit.
  if (trusted && existing !== undefined && !existing.trusted) await clearMeasurements(existing.id);
  const { baseSha, ancestors, tree, baseTree, headSha } =
    input.ancestors !== undefined
      ? {
          baseSha: body.base_sha ?? null,
          ancestors: input.ancestors,
          ...(input.trees ?? { tree: null, baseTree: null }),
          headSha: body.head_sha ?? null,
        }
      : // Later shards of the same commit reuse what the first shard fetched.
        existing !== undefined && existing.ancestors.length > 1
        ? existing
        : await resolveCommit(identity.repository, identity.sha, body.base_sha ?? null);
  // The commit status goes to the head, so it comes from GitHub's merge commit, not the upload.
  const pullHead = identity.prNumber === null ? null : headSha;
  if (body.head_sha !== undefined && pullHead !== null && body.head_sha !== pullHead) {
    logger.warn("seabed.head.mismatch", { repository: identity.repository, sha: identity.sha });
  }

  const now = Date.now();
  const run = await upsertRun(
    {
      repository: identity.repository,
      sha: identity.sha,
      arch: body.arch,
      event: identity.event,
      ref: identity.ref,
      prNumber: identity.prNumber,
      headSha: pullHead,
      baseSha,
      ancestors,
      tree,
      baseTree,
      githubRunId: identity.runId,
      githubRunAttempt: identity.runAttempt,
      trusted,
    },
    now,
  );
  await upsertMeasurements(run.id, body.metric, body.benchmarks);

  const comparisons = await loadComparisons(run);
  await saveSummaries(run.id, summariesOf(comparisons));
  await scheduleReports(run, now);
  const uploaded = comparisons.filter(({ metric }) => metric === body.metric);
  const [{ comparison }] = uploaded;
  return {
    url: runUrl(origin, run),
    metric: body.metric,
    summary: comparison.summary,
    markdown: renderRunReport({ run: runContext(run, origin), comparisons: uploaded }),
  };
}

interface ResolvedCommit {
  baseSha: string | null;
  ancestors: string[];
  tree: string | null;
  baseTree: string | null;
  /** The merge commit's second parent: the pull request's head. Null when GitHub can't say. */
  headSha: string | null;
}

/**
 * The measured commit's tree, its first parent, and the base-branch history from that parent.
 * For a pull request's merge commit, the first parent is the commit GitHub merged into: the base
 * branch's tip, which can be newer than the event's base, or for a stacked pull request, the head
 * of the pull request below. Falls back to the base the upload reported when GitHub can't answer.
 */
async function resolveCommit(repository: string, sha: string, reported: string | null): Promise<ResolvedCommit> {
  const fallback = {
    baseSha: reported,
    ancestors: reported === null ? [] : [reported],
    tree: null,
    baseTree: null,
    headSha: null,
  };
  const github = gitHubApp();
  if (github === null) return fallback;
  try {
    const measured = await github.commit(repository, sha);
    const [baseSha, headSha = null] = measured.parents;
    if (baseSha === undefined) return { baseSha: null, ancestors: [], tree: measured.tree, baseTree: null, headSha };
    const commits = await github.commitsFrom(repository, baseSha, MAX_ANCESTORS);
    if (commits[0]?.sha !== baseSha) {
      return { ...fallback, baseSha, ancestors: [baseSha], tree: measured.tree, headSha };
    }
    return {
      baseSha,
      ancestors: commits.map((commit) => commit.sha),
      tree: measured.tree,
      baseTree: commits[0].tree,
      headSha,
    };
  } catch (error) {
    logger.warn("seabed.ancestors.failed", { repository, sha, error: String(error) });
    return fallback;
  }
}
