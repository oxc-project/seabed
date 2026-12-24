import { describe, expect, it } from "vite-plus/test";
import { buildTrends, type Trend, type TrendRow } from "./trend";

const RUNS = Array.from({ length: 8 }, (_, index) => ({ id: 100 + index }));

/** Rows for one benchmark from values by commit index; `undefined` skips that commit. */
function rows(benchmark: string, values: readonly (number | undefined)[]): TrendRow[] {
  return values.flatMap((value, index) => (value === undefined ? [] : [{ runId: 100 + index, benchmark, value }]));
}

/** Every measured commit's value, redrawn from a trend's kept points, to check that they lose nothing. */
function expandTrend(trend: Pick<Trend, "stretches">): Map<number, number> {
  const values = new Map<number, number>();
  for (const stretch of trend.stretches) {
    for (let point = 0; point < stretch.length; point++) {
      const [index, value] = stretch[point];
      const end = point + 1 < stretch.length ? stretch[point + 1][0] : index + 1;
      for (let at = index; at < end; at++) values.set(at, value);
    }
  }
  return values;
}

function expanded(values: readonly (number | undefined)[]): Map<number, number> {
  return new Map(values.flatMap((value, index) => (value === undefined ? [] : [[index, value] as const])));
}

describe("buildTrends", () => {
  it("keeps only the ends of a constant series", () => {
    const [trend] = buildTrends(RUNS, rows("a", [5, 5, 5, 5, 5, 5, 5, 5]));
    expect(trend.stretches).toEqual([
      [
        [0, 5],
        [7, 5],
      ],
    ]);
    expect(trend.changes).toEqual([]);
    expect(trend.rangeChange).toBe(0);
  });

  it("keeps both sides of a change", () => {
    const values = [10, 10, 10, 12, 12, 12, 12, 12];
    const [trend] = buildTrends(RUNS, rows("a", values));
    expect(trend.stretches).toEqual([
      [
        [0, 10],
        [2, 10],
        [3, 12],
        [7, 12],
      ],
    ]);
    expect(trend.changes).toEqual([{ index: 3, from: 10, to: 12 }]);
    expect(trend.first).toBe(10);
    expect(trend.last).toBe(12);
    expect(trend.rangeChange).toBeCloseTo(0.2);
    expect(expandTrend(trend)).toEqual(expanded(values));
  });

  it("starts a benchmark added midway at its first commit", () => {
    const values = [undefined, undefined, undefined, 7, 7, 7, 7, 7];
    const [trend] = buildTrends(RUNS, rows("a", values));
    expect(trend.stretches).toEqual([
      [
        [3, 7],
        [7, 7],
      ],
    ]);
    expect(trend.changes).toEqual([]);
  });

  it("splits a series at a gap and still reports a change across it", () => {
    const values = [4, 4, 4, undefined, 6, 6, 6, 6];
    const [trend] = buildTrends(RUNS, rows("a", values));
    expect(trend.stretches).toEqual([
      [
        [0, 4],
        [2, 4],
      ],
      [
        [4, 6],
        [7, 6],
      ],
    ]);
    expect(trend.changes).toEqual([{ index: 4, from: 4, to: 6 }]);
    expect(expandTrend(trend)).toEqual(expanded(values));
  });

  it("redraws back-to-back changes exactly", () => {
    const values = [1, 2, 3, 3, 2, 2, 2, 9];
    const [trend] = buildTrends(RUNS, rows("a", values));
    expect(trend.changes.map((change) => change.index)).toEqual([1, 2, 4, 7]);
    expect(expandTrend(trend)).toEqual(expanded(values));
  });

  it("keeps benchmarks independent and sorted by name", () => {
    const trends = buildTrends(RUNS, [...rows("b", [1, 1, 1, 1, 2, 2, 2, 2]), ...rows("a", [3, 3, 3, 3, 3, 3, 3, 3])]);
    expect(trends.map((trend) => [trend.name, trend.changes.length])).toEqual([
      ["a", 0],
      ["b", 1],
    ]);
  });

  it("ignores rows from runs outside the range", () => {
    const trends = buildTrends(RUNS, [{ runId: 1, benchmark: "a", value: 1 }]);
    expect(trends).toEqual([]);
  });
});
