/**
 * Results from pull requests from forks.
 *
 * GitHub gives a fork's `pull_request` workflow no OIDC token, so its job can't authenticate an
 * upload. Instead it saves the counts as artifacts named `seabed-fork-*` and announces the run.
 * Once the run finishes, Seabed reads everything from GitHub with its app: the run, the pull
 * request, the merge commit, and the artifacts. The announcement only names a run, so a forged
 * one costs a few API calls and stores nothing.
 *
 * The fork's code produced the counts, so they're stored as untrusted: they report on their own
 * pull request and never become a baseline.
 */
import { z } from "zod";
import type { Artifact, GitHubApp, PullRequest, WorkflowRun } from "./github";
import { MAX_BENCHMARKS_PER_UPLOAD } from "./constants";
import type { UploadIdentity } from "./oidc";
import { shaSchema, uploadBodySchema, type UploadBody } from "./upload";
import { ZipError, readZip } from "./zip";

export const FORK_ARTIFACT_PREFIX = "seabed-fork-";
/** More than any workflow needs: one artifact per job that uploads. */
export const MAX_FORK_ARTIFACTS = 50;
export const MAX_ARTIFACT_BYTES = 1024 * 1024;
export const MAX_UNZIPPED_BYTES = 8 * 1024 * 1024;
/** Result files a run's artifacts may hold in all: one per job, architecture and metric is plenty. */
export const MAX_FORK_PAYLOADS = 100;

export const forkAnnouncementSchema = z.object({
  repository: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  run_id: z.string().regex(/^\d{1,20}$/),
  run_attempt: z.number().int().positive().max(1000).default(1),
});

export type ForkAnnouncement = z.infer<typeof forkAnnouncementSchema>;

/**
 * One file in a fork's artifact: an upload body plus what an OIDC token would have said, which
 * Seabed checks against GitHub before using it.
 */
export const forkPayloadSchema = uploadBodySchema.extend({
  /** The commit the job measured: GitHub's merge commit for the pull request. */
  sha: shaSchema,
  pr_number: z.number().int().positive(),
});

export type ForkPayload = z.infer<typeof forkPayloadSchema>;

export interface ForkUpload {
  identity: UploadIdentity;
  body: UploadBody;
}

export type ForkCheck =
  | { kind: "wait" }
  | { kind: "reject"; reason: string }
  | { kind: "accept"; uploads: ForkUpload[] };

export type ForkSource = Pick<
  GitHubApp,
  "workflowRun" | "pullRequest" | "runArtifacts" | "downloadArtifact" | "commit"
>;

const reject = (reason: string): ForkCheck => ({ kind: "reject", reason });

/**
 * Reads a fork's finished workflow run and returns its uploads once everything checks out:
 * - the run belongs to `repository`, ran for a `pull_request` event, and came from another repository;
 * - the pull request its artifacts name has that run's head repository and branch;
 * - the commit they name is a merge whose second parent is the run's head commit, as GitHub's
 *   `refs/pull/<n>/merge` commit is.
 */
export async function collectForkRun(
  github: ForkSource,
  repository: string,
  runId: string,
  runAttempt?: number,
): Promise<ForkCheck> {
  const run = await github.workflowRun(repository, runId);
  const fullName = run.repository.full_name;
  if (fullName.toLowerCase() !== repository.toLowerCase()) return reject(`Run ${runId} belongs to ${fullName}`);
  // Everything that can be checked before the run finishes is, so an announcement of some other
  // run that's in progress doesn't hold a waiting slot until it ends.
  if (run.event !== "pull_request") return reject(`Run ${runId} ran for ${run.event}, not pull_request`);
  const headRepository = run.head_repository?.full_name;
  if (headRepository === undefined) return reject(`Run ${runId} has no head repository`);
  if (headRepository.toLowerCase() === fullName.toLowerCase()) {
    return reject(`Run ${runId} isn't from a fork; it uploads with an OIDC token`);
  }
  // A re-run announces its own attempt, so an older attempt is superseded and a later one is forged.
  if (runAttempt !== undefined && run.run_attempt !== runAttempt) {
    return reject(`Run ${runId} is on attempt ${run.run_attempt}, not ${runAttempt}`);
  }
  if (run.status !== "completed") return { kind: "wait" };

  const artifacts = forkArtifacts(await github.runArtifacts(repository, runId), run);
  if (artifacts.length === 0) return reject(`Run ${runId} has no ${FORK_ARTIFACT_PREFIX}* artifacts`);
  if (artifacts.length > MAX_FORK_ARTIFACTS) {
    return reject(`Run ${runId} has more than ${MAX_FORK_ARTIFACTS} ${FORK_ARTIFACT_PREFIX}* artifacts`);
  }

  const payloads: ForkPayload[] = [];
  for (const artifact of artifacts) {
    if (artifact.size_in_bytes > MAX_ARTIFACT_BYTES) return reject(`Artifact ${artifact.name} is too large`);
    const archive = await github.downloadArtifact(repository, artifact.id, MAX_ARTIFACT_BYTES);
    const parsed = await parseArtifact(archive);
    if (typeof parsed === "string") return reject(`Artifact ${artifact.name}: ${parsed}`);
    payloads.push(...parsed);
  }
  if (payloads.length === 0) return reject(`Run ${runId}'s artifacts hold no results`);
  if (payloads.length > MAX_FORK_PAYLOADS) {
    return reject(`Run ${runId}'s artifacts hold more than ${MAX_FORK_PAYLOADS} result files`);
  }

  // Every job in a run checks out the same merge commit, so the files agree on it.
  const shas = new Set(payloads.map((payload) => payload.sha));
  const numbers = new Set(payloads.map((payload) => payload.pr_number));
  if (shas.size > 1 || numbers.size > 1)
    return reject(`Run ${runId}'s artifacts name different commits or pull requests`);
  const [{ sha, pr_number: prNumber }] = payloads;

  const pull = await github.pullRequest(repository, prNumber);
  const mismatch = pullMismatch(pull, run, fullName);
  if (mismatch !== null) return reject(mismatch);

  const commit = await github.commit(repository, sha);
  if (commit.parents.length !== 2 || commit.parents[1] !== run.head_sha) {
    return reject(`${sha} isn't a merge of run ${runId}'s head ${run.head_sha}`);
  }

  const identity: UploadIdentity = {
    repository: fullName,
    owner: fullName.slice(0, fullName.indexOf("/")),
    sha,
    ref: `refs/pull/${prNumber}/merge`,
    event: "pull_request",
    runId: String(run.id),
    runAttempt: run.run_attempt,
    prNumber,
  };
  // One upload per architecture and metric, whatever number of jobs measured them, so a run is
  // bounded like a trusted upload. Later files win, as later attempts' artifacts come last.
  const merged = new Map<string, UploadBody>();
  for (const { sha: _sha, pr_number: _number, head_sha: _head, ...body } of payloads) {
    const key = `${body.arch}/${body.metric}`;
    const previous = merged.get(key);
    merged.set(key, { ...body, benchmarks: { ...previous?.benchmarks, ...body.benchmarks } });
  }
  for (const [key, body] of merged) {
    if (Object.keys(body.benchmarks).length > MAX_BENCHMARKS_PER_UPLOAD) {
      return reject(`Run ${runId} measured more than ${MAX_BENCHMARKS_PER_UPLOAD} ${key} benchmarks`);
    }
  }
  return {
    kind: "accept",
    uploads: [...merged.values()].map((body) => ({
      identity,
      // The head comes from GitHub, not the artifact, since the commit status goes there.
      body: { ...body, head_sha: run.head_sha },
    })),
  };
}

/** The run's unexpired Seabed artifacts, oldest first, so later attempts' counts win. */
function forkArtifacts(artifacts: Artifact[], run: WorkflowRun): Artifact[] {
  return artifacts
    .filter(
      (artifact) =>
        artifact.name.startsWith(FORK_ARTIFACT_PREFIX) &&
        !artifact.expired &&
        (artifact.workflow_run?.id ?? run.id) === run.id,
    )
    .sort((a, b) => a.id - b.id);
}

function pullMismatch(pull: PullRequest, run: WorkflowRun, repository: string): string | null {
  if (pull.base.repo.full_name.toLowerCase() !== repository.toLowerCase()) {
    return `Pull request #${pull.number} doesn't target ${repository}`;
  }
  const head = pull.head.repo?.full_name;
  if (head?.toLowerCase() !== run.head_repository?.full_name.toLowerCase() || pull.head.ref !== run.head_branch) {
    return `Run ${run.id} didn't run for pull request #${pull.number}`;
  }
  return null;
}

/** The results in an artifact's JSON files, or why they can't be used. */
export async function parseArtifact(archive: Uint8Array): Promise<ForkPayload[] | string> {
  let entries;
  try {
    entries = await readZip(archive, MAX_UNZIPPED_BYTES);
  } catch (error) {
    if (error instanceof ZipError) return error.message;
    throw error;
  }
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const payloads: ForkPayload[] = [];
  for (const entry of entries) {
    if (!entry.name.endsWith(".json")) continue;
    let json: unknown;
    try {
      json = JSON.parse(decoder.decode(entry.data));
    } catch {
      return `${entry.name} isn't valid JSON`;
    }
    const parsed = forkPayloadSchema.safeParse(json);
    if (!parsed.success) return `${entry.name} isn't a Seabed fork upload: ${parsed.error.issues[0]?.message}`;
    payloads.push(parsed.data);
  }
  return payloads;
}
