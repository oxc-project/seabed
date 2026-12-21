import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "void/schema-d1";
import type { Summaries, Summary } from "../src/compare";
import { METRICS } from "../src/constants";

/** One measured commit on one architecture. Shards of the same workflow merge into it. */
export const runs = sqliteTable(
  "runs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    repository: text("repository").notNull(),
    sha: text("sha").notNull(),
    arch: text("arch", { enum: ["amd64", "arm64"] }).notNull(),
    event: text("event").notNull(),
    ref: text("ref").notNull(),
    prNumber: integer("pr_number"),
    headSha: text("head_sha"),
    baseSha: text("base_sha"),
    /** Base-branch commits to search for baselines, newest first, starting at `baseSha`. */
    ancestors: text("ancestors", { mode: "json" }).$type<string[]>().notNull(),
    /** The measured commit's tree. Runs with the same tree measured the same code. */
    tree: text("tree"),
    /** `baseSha`'s tree, which finds the base's counts in runs measured under other commits. */
    baseTree: text("base_tree"),
    githubRunId: text("github_run_id").notNull(),
    githubRunAttempt: integer("github_run_attempt").notNull(),
    /**
     * False for runs measured by a pull request from a fork, whose code produced the counts and
     * whose upload Seabed could only verify through GitHub, not with an OIDC token. Such runs
     * report on their own pull request and are never a baseline.
     */
    trusted: integer("trusted", { mode: "boolean" }).notNull().default(true),
    /**
     * Each metric's summary, written with each upload; pages compute full comparisons live. Runs
     * cached before metrics existed hold a bare summary for instructions; see `normalizeSummaries`.
     */
    summary: text("summary", { mode: "json" }).$type<Summaries | Summary>(),
    /** Set while Seabed waits for the uploading workflow run to finish before reporting. */
    awaitingSince: integer("awaiting_since"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("runs_commit").on(table.repository, table.sha, table.arch),
    index("runs_pull").on(table.repository, table.prNumber),
    index("runs_base").on(table.repository, table.baseSha),
    index("runs_tree").on(table.repository, table.tree),
    index("runs_base_tree").on(table.repository, table.baseTree),
    index("runs_history").on(table.repository, table.arch, table.event, table.ref, table.createdAt),
  ],
);

export const measurements = sqliteTable(
  "measurements",
  {
    runId: integer("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    benchmark: text("benchmark").notNull(),
    /** What `value` counts. Each metric compares only with the same metric. */
    metric: text("metric", { enum: METRICS }).notNull().default("instructions"),
    value: integer("value").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.runId, table.benchmark, table.metric] }),
    index("measurements_benchmark").on(table.benchmark, table.metric, table.runId),
  ],
);

/** The sticky report comment on each pull request. */
export const prComments = sqliteTable(
  "pr_comments",
  {
    repository: text("repository").notNull(),
    prNumber: integer("pr_number").notNull(),
    commentId: integer("comment_id"),
    claimedAt: integer("claimed_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.repository, table.prNumber] })],
);

/**
 * Workflow runs of pull requests from forks that announced results. Each attempt is fetched once,
 * after it finishes; the announcement only names the run, so Seabed reads everything from GitHub.
 */
export const forkRuns = sqliteTable(
  "fork_runs",
  {
    repository: text("repository").notNull(),
    runId: text("run_id").notNull(),
    runAttempt: integer("run_attempt").notNull(),
    /** `pending` until Seabed fetches the run, then `accepted` or `rejected`. */
    state: text("state", { enum: ["pending", "accepted", "rejected"] }).notNull(),
    /** Why the run was rejected, for debugging. */
    reason: text("reason"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.repository, table.runId, table.runAttempt] }),
    index("fork_runs_pending").on(table.repository, table.state),
  ],
);
