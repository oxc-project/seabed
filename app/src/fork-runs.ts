import { env } from "void/env";
import { logger } from "void/log";
import { queues } from "void/queues";
import { UploadConflictError, acceptUpload } from "./accept";
import { collectForkRun, type ForkAnnouncement } from "./fork";
import { GitHubError } from "./github";
import { parseOwners } from "./oidc";
import { MAX_WAIT_MS, gitHubApp } from "./publish";
import { registerForkRun, settleForkRun } from "./runs";

export interface ForkMessage {
  repository: string;
  runId: string;
  runAttempt: number;
  /** When the run was announced, to stop waiting for a run that never finishes. */
  since: number;
}

/** How often Seabed checks whether an announced run has finished. */
const FORK_POLL_SECONDS = 60;
/** Announced runs a repository may have waiting at once, which bounds forged announcements. */
const MAX_PENDING_FORK_RUNS = 100;
/**
 * Announcements a repository may make in an hour, whatever became of them. Each costs GitHub API
 * calls from the app's installation, so this keeps forged ones from spending its rate limit.
 */
const MAX_HOURLY_FORK_RUNS = 300;
const HOUR_MS = 60 * 60 * 1000;
/** Settled announcements are kept this long for debugging, then deleted. */
const FORK_RUN_RETENTION_MS = 7 * 24 * HOUR_MS;

export interface AnnounceResult {
  status: 200 | 202 | 403 | 429 | 503;
  message: string;
}

/** Records an announced fork run and schedules Seabed to read it once it finishes. */
export async function announceForkRun(announcement: ForkAnnouncement, now = Date.now()): Promise<AnnounceResult> {
  const { repository, run_id: runId, run_attempt: runAttempt } = announcement;
  const owner = repository.slice(0, repository.indexOf("/")).toLowerCase();
  if (!parseOwners(env.SEABED_ALLOWED_OWNERS).has(owner)) {
    return { status: 403, message: `Uploads from ${owner} are not allowed` };
  }
  if (gitHubApp() === null) return { status: 503, message: "Seabed needs its GitHub App to read runs from forks" };

  const registered = await registerForkRun(repository, runId, runAttempt, now, {
    maxPending: MAX_PENDING_FORK_RUNS,
    since: now - MAX_WAIT_MS,
    maxPerHour: MAX_HOURLY_FORK_RUNS,
    hourStart: now - HOUR_MS,
    pruneBefore: now - FORK_RUN_RETENTION_MS,
  });
  if (registered === "busy") return { status: 429, message: `${repository} has too many fork runs waiting` };
  if (registered === "duplicate") return { status: 200, message: `Run ${runId} was already announced` };
  await queues.fork.send({ repository, runId, runAttempt, since: now }, { delaySeconds: FORK_POLL_SECONDS });
  return { status: 202, message: `Seabed will read run ${runId} once it finishes` };
}

/** Reads an announced run once it finishes, and stores its counts as untrusted if they check out. */
export async function processForkRun(message: ForkMessage, now = Date.now()): Promise<void> {
  const { repository, runId, runAttempt } = message;
  const settle = async (state: "accepted" | "rejected", reason: string | null) => {
    if (state === "rejected") logger.info("seabed.fork.rejected", { repository, runId, reason });
    await settleForkRun(repository, runId, runAttempt, state, reason, now);
  };

  const github = gitHubApp();
  if (github === null) return settle("rejected", "No GitHub App configured");

  let check;
  try {
    check = await collectForkRun(github, repository, runId, runAttempt);
  } catch (error) {
    // Runs that don't exist, or that the app can't read, never will; anything else retries,
    // including a rate limit, which would otherwise reject real runs while it lasts.
    if (
      error instanceof GitHubError &&
      !error.rateLimited &&
      (error.status === 403 || error.status === 404 || error.status === 413)
    ) {
      return settle("rejected", error.message);
    }
    throw error;
  }

  if (check.kind === "wait") {
    if (now - message.since >= MAX_WAIT_MS) return settle("rejected", "The run didn't finish in time");
    await queues.fork.send(message, { delaySeconds: FORK_POLL_SECONDS });
    return;
  }
  if (check.kind === "reject") return settle("rejected", check.reason);

  try {
    for (const upload of check.uploads) {
      await acceptUpload({ ...upload, origin: env.SEABED_PUBLIC_URL, trusted: false });
    }
  } catch (error) {
    if (error instanceof UploadConflictError) return settle("rejected", error.message);
    throw error;
  }
  await settle("accepted", null);
}
