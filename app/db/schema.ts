import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "void/schema-d1";
import type { Summary } from "../src/compare";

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
    githubRunId: text("github_run_id").notNull(),
    githubRunAttempt: integer("github_run_attempt").notNull(),
    /** Written with each upload; pages compute full comparisons live. */
    summary: text("summary", { mode: "json" }).$type<Summary>(),
    /** Set while Seabed waits for the uploading workflow run to finish before reporting. */
    awaitingSince: integer("awaiting_since"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("runs_commit").on(table.repository, table.sha, table.arch),
    index("runs_pull").on(table.repository, table.prNumber),
    index("runs_base").on(table.repository, table.baseSha),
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
    instructions: integer("instructions").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.runId, table.benchmark] }),
    index("measurements_benchmark").on(table.benchmark, table.runId),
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
