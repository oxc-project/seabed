import { forkRuns, measurements, prComments, runs } from "@schema";
import { and, count, db, desc, eq, gte, inArray, isNotNull, isNull, lt, max, ne, or, sql } from "void/db";
import {
  compare,
  discountCycles,
  pickBaselines,
  type BaselineCandidate,
  type Comparison,
  type MetricComparison,
  type Summaries,
} from "./compare";
import { DEFAULT_BRANCH_EVENTS, DEFAULT_BRANCH_REF, METRICS, type Arch, type Metric } from "./constants";
import { buildTrends, type TrendRow } from "./trend";

export type Run = typeof runs.$inferSelect;
export type NewRun = Omit<typeof runs.$inferInsert, "id" | "summary" | "awaitingSince" | "createdAt" | "updatedAt">;

/** D1 accepts at most 100 bound parameters per statement; each measurement uses 4. */
const MEASUREMENT_CHUNK = 25;

export async function findRun(repository: string, sha: string, arch: Arch): Promise<Run | undefined> {
  const [run] = await db
    .select()
    .from(runs)
    .where(and(eq(runs.repository, repository), eq(runs.sha, sha), eq(runs.arch, arch)));
  return run;
}

/** Whether any architecture has trusted results for the commit. */
export async function hasTrustedRun(repository: string, sha: string): Promise<boolean> {
  const [row] = await db
    .select({ id: runs.id })
    .from(runs)
    .where(and(eq(runs.repository, repository), eq(runs.sha, sha), eq(runs.trusted, true)))
    .limit(1);
  return row !== undefined;
}

/** Drops a run's counts, before trusted results replace a fork's. */
export async function clearMeasurements(runId: number): Promise<void> {
  await db.delete(measurements).where(eq(measurements.runId, runId));
}

export async function getRun(id: number): Promise<Run | undefined> {
  const [run] = await db.select().from(runs).where(eq(runs.id, id));
  return run;
}

export async function upsertRun(values: NewRun, now: number): Promise<Run> {
  const { repository: _repository, sha: _sha, arch: _arch, ...mutable } = values;
  const [run] = await db
    .insert(runs)
    .values({ ...values, createdAt: now, updatedAt: now })
    .onConflictDoUpdate({
      target: [runs.repository, runs.sha, runs.arch],
      set: { ...mutable, updatedAt: now },
    })
    .returning();
  return run;
}

export async function upsertMeasurements(
  runId: number,
  metric: Metric,
  benchmarks: Record<string, number>,
): Promise<void> {
  const rows = Object.entries(benchmarks).map(([benchmark, value]) => ({ runId, benchmark, metric, value }));
  const statements = [];
  for (let start = 0; start < rows.length; start += MEASUREMENT_CHUNK) {
    statements.push(
      db
        .insert(measurements)
        .values(rows.slice(start, start + MEASUREMENT_CHUNK))
        .onConflictDoUpdate({
          target: [measurements.runId, measurements.benchmark, measurements.metric],
          set: { value: sql`excluded.value` },
        }),
    );
  }
  const [first, ...rest] = statements;
  if (first !== undefined) await db.batch([first, ...rest]);
}

/** Caches every metric's summary at once, so concurrent uploads of different metrics can't drop one. */
export async function saveSummaries(runId: number, summaries: Summaries): Promise<void> {
  await db.update(runs).set({ summary: summaries }).where(eq(runs.id, runId));
}

/**
 * Starts waiting for a run's workflow to finish. Returns false when a wait that started after
 * `staleBefore` is already under way.
 */
export async function startAwaiting(runId: number, now: number, staleBefore: number): Promise<boolean> {
  const updated = await db
    .update(runs)
    .set({ awaitingSince: now })
    .where(and(eq(runs.id, runId), or(isNull(runs.awaitingSince), lt(runs.awaitingSince, staleBefore))))
    .returning({ id: runs.id });
  return updated.length > 0;
}

/** Ends the wait that started at `since`. Returns false when another consumer already ended it. */
export async function finishAwaiting(runId: number, since: number): Promise<boolean> {
  const updated = await db
    .update(runs)
    .set({ awaitingSince: null })
    .where(and(eq(runs.id, runId), eq(runs.awaitingSince, since)))
    .returning({ id: runs.id });
  return updated.length > 0;
}

async function headMeasurements(runId: number, metric: Metric): Promise<Map<string, number>> {
  const rows = await db
    .select({ benchmark: measurements.benchmark, value: measurements.value })
    .from(measurements)
    .where(and(eq(measurements.runId, runId), eq(measurements.metric, metric)));
  return new Map(rows.map((row) => [row.benchmark, row.value]));
}

/**
 * The metrics a run measured, in `METRICS` order. Every run has measured at least one; a run
 * without measurements reads as instructions.
 */
export async function measuredMetrics(runId: number): Promise<Metric[]> {
  const rows = await db
    .selectDistinct({ metric: measurements.metric })
    .from(measurements)
    .where(eq(measurements.runId, runId));
  const measured = new Set(rows.map((row) => row.metric));
  const metrics = METRICS.filter((metric) => measured.has(metric));
  return metrics.length > 0 ? metrics : ["instructions"];
}

/**
 * The nearest ancestor's measurement for each benchmark, found in one query. The base commit also
 * matches runs that measured its tree under another commit, such as the merge commit of the
 * pull request below a stacked pull request. Runs from forks are never a baseline: their code
 * produced their counts, and a fork could otherwise match another pull request's base by tree.
 */
async function baselineCandidates(run: Run, metric: Metric): Promise<BaselineCandidate[]> {
  if (run.ancestors.length === 0) return [];
  // One JSON parameter instead of an IN list keeps the query under D1's parameter limit.
  return db.all<BaselineCandidate>(sql`
    WITH sources AS (
      SELECT r.id AS run_id, r.sha AS sha, CAST(a.key AS INTEGER) AS depth, 0 AS by_tree
      FROM json_each(${JSON.stringify(run.ancestors)}) AS a
      JOIN runs AS r
        ON r.sha = a.value AND r.repository = ${run.repository} AND r.arch = ${run.arch} AND r.id <> ${run.id}
          AND r.trusted = 1
      UNION ALL
      SELECT r.id, ${run.ancestors[0]}, 0, 1
      FROM runs AS r
      WHERE r.tree = ${run.baseTree} AND r.repository = ${run.repository} AND r.arch = ${run.arch}
        AND r.id <> ${run.id} AND r.trusted = 1
    ),
    candidates AS (
      SELECT
        m.benchmark AS benchmark,
        m.value AS value,
        s.sha AS sha,
        s.depth AS depth,
        ROW_NUMBER() OVER (PARTITION BY m.benchmark ORDER BY s.depth, s.by_tree, s.run_id DESC) AS position
      FROM sources AS s
      JOIN measurements AS m ON m.run_id = s.run_id AND m.metric = ${metric}
    )
    SELECT benchmark, value, sha, depth FROM candidates WHERE position = 1
  `);
}

/** Runs that form the default branch's history. */
function onDefaultBranch() {
  return and(inArray(runs.event, DEFAULT_BRANCH_EVENTS), eq(runs.ref, DEFAULT_BRANCH_REF));
}

/**
 * For a trusted run on the default branch, each named benchmark's latest measurement from an
 * earlier run on that branch. Benchmarks measured only now and then, such as sizes uploaded by each
 * release, have none among the run's recent ancestors, so they compare with the previous run that
 * measured them. Pull requests never fall back: they compare with their base or not at all.
 */
async function earlierRunCandidates(run: Run, metric: Metric, benchmarks: string[]): Promise<BaselineCandidate[]> {
  if (benchmarks.length === 0 || !run.trusted || run.ref !== DEFAULT_BRANCH_REF) return [];
  if (!DEFAULT_BRANCH_EVENTS.includes(run.event)) return [];
  const rows = await db.all<{ benchmark: string; value: number; sha: string }>(sql`
    WITH candidates AS (
      SELECT
        m.benchmark AS benchmark,
        m.value AS value,
        r.sha AS sha,
        ROW_NUMBER() OVER (PARTITION BY m.benchmark ORDER BY r.created_at DESC, r.id DESC) AS position
      FROM measurements AS m
      JOIN runs AS r ON r.id = m.run_id
      WHERE m.metric = ${metric}
        AND m.benchmark IN (SELECT value FROM json_each(${JSON.stringify(benchmarks)}))
        AND r.repository = ${run.repository} AND r.arch = ${run.arch} AND r.id <> ${run.id} AND r.trusted = 1
        AND r.ref = ${DEFAULT_BRANCH_REF}
        AND r.event IN (SELECT value FROM json_each(${JSON.stringify(DEFAULT_BRANCH_EVENTS)}))
        AND r.created_at < ${run.createdAt}
    )
    SELECT benchmark, value, sha FROM candidates WHERE position = 1
  `);
  return rows.map((row) => ({ ...row, depth: null }));
}

async function compareMetric(run: Run, metric: Metric): Promise<Comparison> {
  const [head, candidates] = await Promise.all([headMeasurements(run.id, metric), baselineCandidates(run, metric)]);
  const baselines = pickBaselines(candidates);
  const missing = [...head.keys()].filter((benchmark) => !baselines.has(benchmark));
  const earlier = await earlierRunCandidates(run, metric, missing);
  return compare(head, pickBaselines([...candidates, ...earlier]));
}

export async function loadComparison(run: Run, metric: Metric): Promise<Comparison> {
  if (metric !== "cycles") return compareMetric(run, metric);
  const [cycles, instructions] = await Promise.all([compareMetric(run, "cycles"), compareMetric(run, "instructions")]);
  return discountCycles(cycles, instructions);
}

/** A comparison for each metric the run measured. */
export async function loadComparisons(run: Run): Promise<MetricComparison[]> {
  const metrics = await measuredMetrics(run.id);
  const comparisons = await Promise.all(
    metrics.map(async (metric) => ({ metric, comparison: await compareMetric(run, metric) })),
  );
  const instructions = comparisons.find(({ metric }) => metric === "instructions")?.comparison;
  if (instructions === undefined) return comparisons;
  return comparisons.map(({ metric, comparison }) => ({
    metric,
    comparison: metric === "cycles" ? discountCycles(comparison, instructions) : comparison,
  }));
}

/** Pull requests with a Seabed comment that a run updated since `since`, most recent first. */
export async function commentedPulls(
  since: number,
  limit: number,
): Promise<{ repository: string; prNumber: number; commentId: number }[]> {
  const rows = await db
    .select({
      repository: prComments.repository,
      prNumber: prComments.prNumber,
      commentId: prComments.commentId,
    })
    .from(prComments)
    .innerJoin(runs, and(eq(runs.repository, prComments.repository), eq(runs.prNumber, prComments.prNumber)))
    .where(and(isNotNull(prComments.commentId), gte(runs.updatedAt, since)))
    .groupBy(prComments.repository, prComments.prNumber)
    .orderBy(desc(max(runs.updatedAt)))
    .limit(limit);
  return rows.flatMap((row) => (row.commentId === null ? [] : [{ ...row, commentId: row.commentId }]));
}

/** Each architecture's most recent run for a pull request. */
export async function latestPullRuns(repository: string, prNumber: number): Promise<Run[]> {
  const latest = db
    .select({ id: max(runs.id) })
    .from(runs)
    .where(and(eq(runs.repository, repository), eq(runs.prNumber, prNumber)))
    .groupBy(runs.arch);
  return db.select().from(runs).where(inArray(runs.id, latest)).orderBy(runs.arch);
}

/** Matches runs whose base commit, or its tree, `run` measured. */
function isBaseOf(run: Pick<Run, "sha" | "tree">) {
  return run.tree === null ? eq(runs.baseSha, run.sha) : or(eq(runs.baseSha, run.sha), eq(runs.baseTree, run.tree));
}

/** The latest runs of pull requests, updated since `since`, whose base `run` measured. */
export async function pullRunsOnBase(run: Run, since: number): Promise<Run[]> {
  const latest = db
    .select({ id: max(runs.id) })
    .from(runs)
    .where(and(eq(runs.repository, run.repository), isNotNull(runs.prNumber), gte(runs.updatedAt, since)))
    .groupBy(runs.prNumber, runs.arch);
  return db
    .select()
    .from(runs)
    .where(and(inArray(runs.id, latest), eq(runs.arch, run.arch), ne(runs.id, run.id), isBaseOf(run)));
}

/** Whether a run that measured `run`'s base started waiting for its workflow after `since`. */
export async function baseIsAwaiting(run: Run, since: number): Promise<boolean> {
  if (run.baseSha === null) return false;
  const base =
    run.baseTree === null ? eq(runs.sha, run.baseSha) : or(eq(runs.sha, run.baseSha), eq(runs.tree, run.baseTree));
  const [row] = await db
    .select({ id: runs.id })
    .from(runs)
    .where(
      and(
        eq(runs.repository, run.repository),
        eq(runs.arch, run.arch),
        ne(runs.id, run.id),
        eq(runs.trusted, true),
        gte(runs.awaitingSince, since),
        base,
      ),
    )
    .limit(1);
  return row !== undefined;
}

export async function listRepositories() {
  return db
    .select({ repository: runs.repository, lastUpload: max(runs.updatedAt), runs: count() })
    .from(runs)
    .groupBy(runs.repository)
    .orderBy(desc(max(runs.updatedAt)));
}

export async function recentMainRuns(repository: string, limit: number): Promise<Run[]> {
  return db
    .select()
    .from(runs)
    .where(and(eq(runs.repository, repository), onDefaultBranch()))
    .orderBy(desc(runs.createdAt))
    .limit(limit);
}

/** The latest run for each pull request and architecture, newest first. */
export async function recentPullRuns(repository: string, limit: number): Promise<Run[]> {
  const latest = db
    .select({ id: max(runs.id) })
    .from(runs)
    .where(and(eq(runs.repository, repository), isNotNull(runs.prNumber)))
    .groupBy(runs.prNumber, runs.arch);
  return db.select().from(runs).where(inArray(runs.id, latest)).orderBy(desc(runs.updatedAt)).limit(limit);
}

export async function runsForCommit(repository: string, sha: string): Promise<Run[]> {
  return db
    .select()
    .from(runs)
    .where(and(eq(runs.repository, repository), eq(runs.sha, sha)))
    .orderBy(runs.arch);
}

export async function benchmarkHistory(
  repository: string,
  arch: Arch,
  benchmark: string,
  metric: Metric,
  limit: number,
) {
  const rows = await db
    .select({ sha: runs.sha, createdAt: runs.createdAt, value: measurements.value })
    .from(measurements)
    .innerJoin(runs, eq(measurements.runId, runs.id))
    .where(
      and(
        eq(measurements.benchmark, benchmark),
        eq(measurements.metric, metric),
        eq(runs.repository, repository),
        eq(runs.arch, arch),
        onDefaultBranch(),
      ),
    )
    .orderBy(desc(runs.createdAt))
    .limit(limit);
  return rows.reverse();
}

export interface CommentClaim {
  row: { commentId: number | null; claimedAt: number };
  inserted: boolean;
}

export async function claimComment(repository: string, prNumber: number, now: number): Promise<CommentClaim> {
  const inserted = await db
    .insert(prComments)
    .values({ repository, prNumber, commentId: null, claimedAt: now })
    .onConflictDoNothing()
    .returning();
  if (inserted.length > 0) return { row: inserted[0], inserted: true };
  const [row] = await db
    .select()
    .from(prComments)
    .where(and(eq(prComments.repository, repository), eq(prComments.prNumber, prNumber)));
  return { row, inserted: false };
}

/** Takes over a stale claim; fails if another consumer took it first. */
export async function takeOverComment(
  repository: string,
  prNumber: number,
  staleClaimedAt: number,
  now: number,
): Promise<boolean> {
  const updated = await db
    .update(prComments)
    .set({ claimedAt: now })
    .where(
      and(
        eq(prComments.repository, repository),
        eq(prComments.prNumber, prNumber),
        isNull(prComments.commentId),
        eq(prComments.claimedAt, staleClaimedAt),
      ),
    )
    .returning();
  return updated.length > 0;
}

export async function setCommentId(repository: string, prNumber: number, commentId: number): Promise<void> {
  await db
    .update(prComments)
    .set({ commentId })
    .where(and(eq(prComments.repository, repository), eq(prComments.prNumber, prNumber)));
}

/** The last `limit` pushes to main on one architecture, oldest first, with each benchmark's trend. */
export async function mainTrend(repository: string, arch: Arch, metric: Metric, limit: number) {
  const recent = await db
    .select({ id: runs.id, sha: runs.sha, createdAt: runs.createdAt })
    .from(runs)
    .where(and(eq(runs.repository, repository), eq(runs.arch, arch), onDefaultBranch()))
    .orderBy(desc(runs.createdAt))
    .limit(limit);
  const commits = recent.reverse();
  if (commits.length === 0) return { commits: [], trends: [] };
  // One JSON parameter instead of an IN list keeps the query under D1's parameter limit.
  const rows = await db.all<TrendRow>(sql`
    SELECT run_id AS runId, benchmark, value
    FROM measurements
    WHERE metric = ${metric} AND run_id IN (SELECT value FROM json_each(${JSON.stringify(commits.map((commit) => commit.id))}))
  `);
  return {
    commits: commits.map(({ sha, createdAt }) => ({ sha, createdAt })),
    trends: buildTrends(commits, rows),
  };
}

export type ForkRunState = (typeof forkRuns.$inferSelect)["state"];

/**
 * Records a fork's announced workflow run attempt. Returns "duplicate" when it was already
 * announced, and "busy" when the repository has `maxPending` announcements since `since` still
 * waiting, or made `maxPerHour` announcements since `hourStart`. Deletes the repository's settled
 * announcements from before `pruneBefore`.
 */
export async function registerForkRun(
  repository: string,
  runId: string,
  runAttempt: number,
  now: number,
  options: { maxPending: number; since: number; maxPerHour: number; hourStart: number; pruneBefore: number },
): Promise<"registered" | "duplicate" | "busy"> {
  await db
    .delete(forkRuns)
    .where(
      and(
        eq(forkRuns.repository, repository),
        ne(forkRuns.state, "pending"),
        lt(forkRuns.updatedAt, options.pruneBefore),
      ),
    );
  const [{ pending }] = await db
    .select({ pending: count() })
    .from(forkRuns)
    .where(
      and(eq(forkRuns.repository, repository), eq(forkRuns.state, "pending"), gte(forkRuns.updatedAt, options.since)),
    );
  if (pending >= options.maxPending) return "busy";
  const [{ recent }] = await db
    .select({ recent: count() })
    .from(forkRuns)
    .where(and(eq(forkRuns.repository, repository), gte(forkRuns.createdAt, options.hourStart)));
  if (recent >= options.maxPerHour) return "busy";
  const inserted = await db
    .insert(forkRuns)
    .values({ repository, runId, runAttempt, state: "pending", createdAt: now, updatedAt: now })
    .onConflictDoNothing()
    .returning({ runId: forkRuns.runId });
  return inserted.length > 0 ? "registered" : "duplicate";
}

export async function settleForkRun(
  repository: string,
  runId: string,
  runAttempt: number,
  state: Exclude<ForkRunState, "pending">,
  reason: string | null,
  now: number,
): Promise<void> {
  await db
    .update(forkRuns)
    .set({ state, reason, updatedAt: now })
    .where(and(eq(forkRuns.repository, repository), eq(forkRuns.runId, runId), eq(forkRuns.runAttempt, runAttempt)));
}
