import { env } from "void/env";
import { logger } from "void/log";
import { GitHubApp, GitHubError, decideCommentAction, readAppConfig } from "./github";
import { commitStatus, renderPullComment, type ArchReport, type RunContext } from "./report";
import {
  claimComment,
  getRun,
  latestPullRuns,
  loadComparison,
  saveSummary,
  setCommentId,
  takeOverComment,
  type Run,
} from "./runs";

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
    url: runUrl(origin, run),
  };
}

export type ReportOutcome = "done" | "retry";

/**
 * Refreshes a run's cached summary and, for pull requests, the sticky comment and commit status.
 * Returns "retry" while another consumer is creating the pull request's comment.
 */
export async function reportRun(runId: number, now = Date.now()): Promise<ReportOutcome> {
  const run = await getRun(runId);
  if (run === undefined) return "done";
  const comparison = await loadComparison(run);
  await saveSummary(run.id, comparison.summary);

  const github = gitHubApp();
  if (run.prNumber === null || github === null) return "done";
  const origin = env.SEABED_PUBLIC_URL;

  const latest = await latestPullRuns(run.repository, run.prNumber);
  const reports: ArchReport[] = await Promise.all(
    latest.map(async (pullRun) => ({
      run: runContext(pullRun, origin),
      comparison: pullRun.id === run.id ? comparison : await loadComparison(pullRun),
    })),
  );
  const body = renderPullComment(run.prNumber, reports);
  if ((await publishComment(github, run.repository, run.prNumber, body, now)) === "retry") return "retry";

  // A newer push to the pull request supersedes this run; its own message sets the status.
  const isLatest = latest.some((pullRun) => pullRun.id === run.id);
  if (isLatest && run.headSha !== null) {
    const set = await github.setStatus(run.repository, run.headSha, {
      context: `seabed/${run.arch}`,
      ...commitStatus(comparison.summary),
      target_url: runUrl(origin, run),
    });
    if (!set) logger.info("seabed.status.skipped", { repository: run.repository, reason: "no statuses:write" });
  }
  return "done";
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
  if (action === "update" && claim.row.commentId !== null) {
    try {
      await github.updateComment(repository, claim.row.commentId, body);
      return "done";
    } catch (error) {
      // Someone deleted the comment; post a new one.
      if (!(error instanceof GitHubError && error.status === 404)) throw error;
      logger.warn("seabed.comment.recreate", { repository, prNumber });
    }
  }
  const commentId = await github.createComment(repository, prNumber, body);
  await setCommentId(repository, prNumber, commentId);
  return "done";
}
