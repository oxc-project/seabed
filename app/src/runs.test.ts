import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { Metric } from "./constants";
import { loadComparisons, type Run } from "./runs";

const BASE = "3".repeat(40);

const database = vi.hoisted(() => ({
  /** Answers a statement with its rows. */
  query: (_sql: string, _params: unknown[]): Record<string, unknown>[] => [],
}));

vi.mock("void/db", async (importOriginal) => {
  const original = await importOriginal<typeof import("void/db")>();
  const prepare = (sql: string) => ({
    bind: (...params: unknown[]) => ({
      all: async () => ({ results: database.query(sql, params) }),
      raw: async () => database.query(sql, params).map((row) => Object.values(row)),
    }),
  });
  const d1 = { prepare, withSession: () => ({ prepare }) } as unknown as D1Database;
  return { ...original, db: original.createDb(d1) };
});

describe("loadComparisons", () => {
  const run = {
    id: 2,
    repository: "oxc-project/oxc",
    sha: "1".repeat(40),
    arch: "amd64",
    event: "pull_request",
    ref: "refs/pull/7/merge",
    ancestors: [BASE],
    baseTree: null,
    trusted: true,
  } as Run;
  let head: Partial<Record<Metric, number>>;
  let afterRead: (metric: Metric) => void;

  beforeEach(() => {
    head = { instructions: 1000, cycles: 1030 };
    afterRead = () => {};
    database.query = (sql, params) => {
      if (sql.startsWith("select distinct")) return Object.keys(head).map((metric) => ({ metric }));
      const metric = params.at(-1) as Metric;
      if (sql.includes("WITH sources")) return [{ benchmark: "parser", value: 1000, sha: BASE, depth: 0 }];
      if (!sql.startsWith("select") || !sql.includes('from "measurements"'))
        throw new Error(`Unexpected query: ${sql}`);
      const rows = [{ benchmark: "parser", value: head[metric] }];
      afterRead(metric);
      return rows;
    };
  });

  it("decides which cycles are noise from the instructions it reports, even when they change meanwhile", async () => {
    let reads = 0;
    afterRead = (metric) => {
      if (metric !== "instructions") return;
      reads++;
      // Another upload replaces the count as soon as it was read.
      head.instructions = 1100;
    };
    const [instructions, cycles] = await loadComparisons(run);
    expect(reads).toBe(1);
    expect(instructions.comparison.rows[0]).toMatchObject({ head: 1000, status: "unchanged" });
    expect(cycles.comparison.rows[0]).toMatchObject({ head: 1030, status: "unchanged", noise: true });
  });

  it("counts cycles that moved when the run didn't measure instructions", async () => {
    delete head.instructions;
    const [cycles] = await loadComparisons(run);
    expect(cycles.metric).toBe("cycles");
    expect(cycles.comparison.rows[0]).toMatchObject({ status: "regressed" });
  });
});
