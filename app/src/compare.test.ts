import { describe, expect, it } from "vite-plus/test";
import { CYCLES_NOISE, THRESHOLD, classify, compare, discountCycles, pickBaselines, type Baseline } from "./compare";

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);

function baselines(entries: Record<string, number>, sha = SHA_A, depth = 0): Map<string, Baseline> {
  return new Map(Object.entries(entries).map(([name, value]) => [name, { value, sha, depth }]));
}

describe("classify", () => {
  it("treats changes within the threshold as unchanged", () => {
    expect(classify(THRESHOLD)).toBe("unchanged");
    expect(classify(-THRESHOLD)).toBe("unchanged");
    expect(classify(0)).toBe("unchanged");
  });

  it("flags changes beyond the threshold", () => {
    expect(classify(THRESHOLD + 1e-9)).toBe("regressed");
    expect(classify(-THRESHOLD - 1e-9)).toBe("improved");
  });
});

describe("pickBaselines", () => {
  it("keeps the nearest ancestor for each benchmark", () => {
    const picked = pickBaselines([
      { benchmark: "parser", value: 100, sha: SHA_B, depth: 3 },
      { benchmark: "parser", value: 110, sha: SHA_A, depth: 1 },
      { benchmark: "linter", value: 50, sha: SHA_B, depth: 3 },
    ]);
    expect(picked.get("parser")).toEqual({ value: 110, sha: SHA_A, depth: 1 });
    expect(picked.get("linter")).toEqual({ value: 50, sha: SHA_B, depth: 3 });
  });

  it("prefers any ancestor to an earlier run beyond the ancestors", () => {
    const picked = pickBaselines([
      { benchmark: "oxlint", value: 100, sha: SHA_B, depth: null },
      { benchmark: "oxlint", value: 110, sha: SHA_A, depth: 99 },
      { benchmark: "oxfmt", value: 50, sha: SHA_B, depth: null },
    ]);
    expect(picked.get("oxlint")).toEqual({ value: 110, sha: SHA_A, depth: 99 });
    expect(picked.get("oxfmt")).toEqual({ value: 50, sha: SHA_B, depth: null });
  });
});

describe("discountCycles", () => {
  const compared = (head: Record<string, number>, base: Record<string, number>) =>
    compare(new Map(Object.entries(head)), baselines(base));
  const cycles = (value: number) => compared({ parser: value }, { parser: 1000 });

  it("doesn't count small cycle changes when instructions are flat", () => {
    const { rows, summary } = discountCycles(cycles(1040), compared({ parser: 10_005 }, { parser: 10_000 }));
    expect(rows[0]).toMatchObject({ status: "unchanged", noise: true, change: 0.04 });
    expect(summary).toMatchObject({ regressed: 0, unchanged: 1, noise: 1, baselineFound: true });
  });

  it("still counts large ones, and any whose instructions moved, are missing or have another baseline", () => {
    const flat = compared({ parser: 1000 }, { parser: 1000 });
    expect(discountCycles(cycles(1000 * (1 + CYCLES_NOISE) + 1), flat).summary.regressed).toBe(1);
    expect(discountCycles(cycles(1040), compared({ parser: 1002 }, { parser: 1000 })).summary.regressed).toBe(1);
    expect(discountCycles(cycles(1040), compared({ parser: 1000 }, {})).summary.regressed).toBe(1);
    expect(discountCycles(cycles(1040), compared({}, {})).summary.regressed).toBe(1);
    const older = compare(new Map([["parser", 1040]]), baselines({ parser: 1000 }, SHA_B, 2));
    expect(discountCycles(older, flat).summary.regressed).toBe(1);
    expect(discountCycles(cycles(1005), flat).summary.noise).toBeUndefined();
  });
});

describe("compare", () => {
  it("classifies each benchmark and orders the most important first", () => {
    const head = new Map([
      ["same", 1000],
      ["slower", 1100],
      ["faster", 900],
      ["tiny", 1005],
      ["added", 42],
    ]);
    const { rows, summary } = compare(head, baselines({ same: 1000, slower: 1000, faster: 1000, tiny: 1000, gone: 7 }));

    expect(rows.map((row) => [row.benchmark, row.status])).toEqual([
      ["slower", "regressed"],
      ["faster", "improved"],
      ["added", "new"],
      ["gone", "not-measured"],
      ["tiny", "unchanged"],
      ["same", "unchanged"],
    ]);
    expect(rows[0].change).toBeCloseTo(0.1);
    expect(summary).toMatchObject({
      regressed: 1,
      improved: 1,
      unchanged: 2,
      new: 1,
      notMeasured: 1,
      baselineFound: true,
    });
  });

  it("computes the geometric mean over benchmarks measured in both", () => {
    const { summary } = compare(
      new Map([
        ["a", 200],
        ["b", 50],
        ["new", 1],
      ]),
      baselines({ a: 100, b: 100, gone: 1 }),
    );
    // sqrt(2 * 0.5) - 1
    expect(summary.geomeanChange).toBeCloseTo(0);
  });

  it("reports when no baseline exists", () => {
    const { rows, summary } = compare(new Map([["parser", 1]]), new Map());
    expect(rows[0].status).toBe("new");
    expect(summary.baselineFound).toBe(false);
    expect(summary.geomeanChange).toBeNull();
  });
});

describe("counts of zero", () => {
  it("compares from and to zero without dividing by it", () => {
    const { rows, summary } = compare(
      new Map([
        ["still-none", 0],
        ["now-some", 3],
        ["now-none", 0],
        ["more", 220],
      ]),
      baselines({ "still-none": 0, "now-some": 0, "now-none": 5, more: 200 }),
    );
    expect(rows.map((row) => [row.benchmark, row.status, row.change])).toEqual([
      ["now-some", "regressed", Infinity],
      ["more", "regressed", expect.closeTo(0.1)],
      ["now-none", "improved", -1],
      ["still-none", "unchanged", 0],
    ]);
    // Only "more" has a ratio to take; the rest still count by status.
    expect(summary.geomeanChange).toBeCloseTo(0.1);
    expect(summary).toMatchObject({ regressed: 2, improved: 1, unchanged: 1 });
  });
});
