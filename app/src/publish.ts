import { env } from "void/env";
import { logger } from "void/log";
import { queues } from "void/queues";
import { summariesOf, type MetricComparison } from "./compare";
import { GitHubApp, decideCommentAction, isRefusal, readAppConfig, writeStickyComment } from "./github";
import {
  COMMENT_MARKER,
  commitStatus,
  outdatedNote,
  renderPullComment,
  type ArchReport,
  type RunContext,
} from "./report";
import {
  claimComment,
  commentedPulls,
  finishAwaiting,
  getRun,
  latestPullRuns,
  loadComparisons,
  pullRunsOnBase,
  baseIsAwaiting,
  saveSummaries,
  setCommentId,
  startAwaiting,
  takeOverComment,
  type Run,
} from "./runs";

export interface ReportMessage {
  runId: number;
  /** Check whether the run's workflow has finished, rather than report it. */
  settle?: boolean;
}

/** Pull request runs older than this don't refresh when their baseline arrives. */
const BASELINE_REFRESH_WINDOW_MS = 14 * 24 * 60 * 60_000;
/** How often Seabed checks whether the workflow run behind an upload has finished. */
const SETTLE_POLL_SECONDS = 30;
/** GitHub cancels jobs after 6 hours, so a longer wait means Seabed missed the end. */
export const MAX_WAIT_MS = 6 * 60 * 60_000;

/** Whether a run is waiting for its workflow to finish before it reports. */
function isAwaiting(run: Pick<Run, "awaitingSince">, now: number): boolean {
  return run.awaitingSince !== null && now - run.awaitingSince < MAX_WAIT_MS;
}

let app: GitHubApp | null | undefined;

/** The GitHub App client, or null when its credentials aren't configured. */
export function gitHubApp(): GitHubApp | null {
  if (app === undefined) {
    const config = readAppConfig(env);
    app = config === null ? null : new GitHubApp(config);
  }
  return app;
}

export function runUrl(origin: string, run: Pick<Run, "repository" | "sha" | "arch">): string {
  return `${origin.replace(/\/$/, "")}/repos/${run.repository}/runs/${run.sha}?arch=${run.arch}`;
}

export function runContext(run: Run, origin: string): RunContext {
  return {
    repository: run.repository,
    arch: run.arch,
    sha: run.sha,
    headSha: run.headSha,
    baseSha: run.baseSha,
    prNumber: run.prNumber,
    trusted: run.trusted,
    url: runUrl(origin, run),
  };
}

export type ReportOutcome = "done" | "retry";

/**
 * Reports a run once the workflow run that uploaded it finishes, so a workflow whose jobs each
 * upload part of a run updates the pull request once. Uploads from outside a workflow, and
 * deployments without a GitHub App to ask, report right away.
 */
export async function scheduleReports(run: Run, now: number): Promise<void> {
  if (run.githubRunId === "0" || gitHubApp() === null) return enqueueReports(run, now);
  if (await startAwaiting(run.id, now, now - MAX_WAIT_MS)) {
    await queues.report.send({ runId: run.id, settle: true }, { delaySeconds: SETTLE_POLL_SECONDS });
  }
}

/** Keeps waiting while the run's workflow is running, then reports the run once. */
export async function settleRun(runId: number, now = Date.now()): Promise<void> {
  const run = await getRun(runId);
  if (run === undefined || run.awaitingSince === null) return;
  if (isAwaiting(run, now) && !(await workflowFinished(run))) {
    await queues.report.send({ runId, settle: true }, { delaySeconds: SETTLE_POLL_SECONDS });
    return;
  }
  if (await finishAwaiting(run.id, run.awaitingSince)) await enqueueReports(run, now);
}

async function workflowFinished(run: Run): Promise<boolean> {
  const github = gitHubApp();
  if (github === null) return true;
  try {
    return (await github.workflowRunStatus(run.repository, run.githubRunId)) === "completed";
  } catch (error) {
    // Without access to the workflow run, report now rather than after the longest wait.
    if (isRefusal(error, [403, 404])) {
      logger.warn("seabed.settle.unknown", { repository: run.repository, status: error.status });
      return true;
    }
    logger.warn("seabed.settle.failed", { repository: run.repository, error: String(error) });
    return false;
  }
}

/** Reports the run and the pull requests whose base it measured, such as stacked pull requests above it. */
async function enqueueReports(run: Run, now: number): Promise<void> {
  // A fork's run is never a baseline, so no other report depends on it.
  const dependents = run.trusted ? await pullRunsOnBase(run, now - BASELINE_REFRESH_WINDOW_MS) : [];
  const runIds = [run.id, ...dependents.map((pullRun) => pullRun.id)];
  await Promise.all(runIds.map((runId) => queues.report.send({ runId })));
}

/**
 * Refreshes a run's cached summary and, for pull requests, the sticky comment and commit status.
 * Returns "retry" while another consumer is creating the pull request's comment.
 */
export async function reportRun(runId: number, now = Date.now()): Promise<ReportOutcome> {
  const run = await getRun(runId);
  // A run waiting for its workflow reports when the workflow finishes.
  if (run === undefined || isAwaiting(run, now)) return "done";
  const comparisons = await loadComparisons(run);
  await saveSummaries(run.id, summariesOf(comparisons));

  const github = gitHubApp();
  if (run.prNumber === null || github === null) return "done";
  // The base's run reports this pull request again when its workflow finishes.
  if (await baseIsAwaiting(run, now - MAX_WAIT_MS)) return "done";
  const origin = env.SEABED_PUBLIC_URL;

  const latest = await latestPullRuns(run.repository, run.prNumber);

  // The status goes first, so a comment that can't be posted, such as on a locked conversation,
  // never leaves a required check pending. A newer push to the pull request supersedes this run;
  // its own message sets the status. A fork's code produced its counts, so its runs set no status
  // that a required check could rely on. Setting the same status again on a retry is harmless.
  const isLatest = latest.some((pullRun) => pullRun.id === run.id);
  if (isLatest && run.headSha !== null && run.trusted) {
    const set = await github.setStatus(run.repository, run.headSha, {
      context: `seabed/${run.arch}`,
      ...commitStatus(comparisons.map(({ metric, comparison }) => ({ metric, summary: comparison.summary }))),
      target_url: runUrl(origin, run),
    });
    if (!set) logger.info("seabed.status.skipped", { repository: run.repository, reason: "no statuses:write" });
  }

  // A newer run, or another architecture, that's still waiting comments when its workflow finishes.
  if (!latest.some((pullRun) => pullRun.id !== run.id && isAwaiting(pullRun, now))) {
    const body = renderPullComment(run.prNumber, await archReports(latest, origin, new Map([[run.id, comparisons]])));
    if ((await publishComment(github, run.repository, run.prNumber, body, now)) === "retry") return "retry";
  }
  return "done";
}

/** `loaded` holds comparisons already at hand, by run ID. */
async function archReports(
  pullRuns: readonly Run[],
  origin: string,
  loaded: ReadonlyMap<number, MetricComparison[]> = new Map(),
): Promise<ArchReport[]> {
  return Promise.all(
    pullRuns.map(async (pullRun) => ({
      run: runContext(pullRun, origin),
      comparisons: loaded.get(pullRun.id) ?? (await loadComparisons(pullRun)),
    })),
  );
}

/** Comments whose results are older than this aren't checked for newer commits. */
const OUTDATED_WINDOW_MS = 14 * 24 * 60 * 60_000;
/** Each check costs a GitHub request, and D1 and GitHub requests share a Worker's subrequest limit. */
const MAX_OUTDATED_CHECKS = 100;

/**
 * Notes on open pull requests' comments when the latest commit has no results, such as while its
 * workflow run waits for approval, so that older results don't pass for current ones. The next
 * report rewrites the comment without the note.
 */
export async function markOutdatedComments(now = Date.now()): Promise<void> {
  const github = gitHubApp();
  if (github === null) return;
  for (const pull of await commentedPulls(now - OUTDATED_WINDOW_MS, MAX_OUTDATED_CHECKS)) {
    try {
      await markOutdated(github, pull, now);
    } catch (error) {
      logger.warn("seabed.outdated.failed", { ...pull, error: String(error) });
    }
  }
}

async function markOutdated(
  github: GitHubApp,
  { repository, prNumber, commentId }: { repository: string; prNumber: number; commentId: number },
  now: number,
): Promise<void> {
  const { state, head } = await github.pullRequest(repository, prNumber);
  if (state !== "open") return;
  const latest = await latestPullRuns(repository, prNumber);
  // A run that's waiting for its workflow rewrites the comment when it reports.
  if (latest.length === 0 || latest.some((run) => run.headSha === head.sha || isAwaiting(run, now))) return;
  if ((await github.commentBody(repository, commentId)).includes(outdatedNote(repository, head.sha))) return;
  const body = renderPullComment(prNumber, await archReports(latest, env.SEABED_PUBLIC_URL), head.sha);
  await github.updateComment(repository, commentId, body);
  // A report that landed meanwhile may have been overwritten, so send it again.
  const version = (run: Run) => `${run.id}:${run.updatedAt}`;
  const seen = new Set(latest.map(version));
  const newer = (await latestPullRuns(repository, prNumber)).filter((run) => !seen.has(version(run)));
  await Promise.all(newer.map((run) => queues.report.send({ runId: run.id })));
}

async function publishComment(
  github: GitHubApp,
  repository: string,
  prNumber: number,
  body: string,
  now: number,
): Promise<ReportOutcome> {
  const claim = await claimComment(repository, prNumber, now);
  const action = decideCommentAction(claim.row, claim.inserted, now);
  if (action === "wait") return "retry";
  if (action === "take-over" && !(await takeOverComment(repository, prNumber, claim.row.claimedAt, now))) {
    return "retry";
  }
  const knownId = action === "update" ? claim.row.commentId : null;
  const commentId = await writeStickyComment(github, repository, prNumber, COMMENT_MARKER, body, knownId, (id, error) =>
    logger.warn("seabed.comment.skip", { repository, prNumber, commentId: id, status: error.status }),
  );
  if (commentId !== knownId) await setCommentId(repository, prNumber, commentId);
  return "done";
}
