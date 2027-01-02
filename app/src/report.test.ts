import { describe, expect, it } from "vite-plus/test";
import { compare, discountCycles, type Baseline, type Comparison } from "./compare";
import { METRICS, type Metric } from "./constants";
import {
  COMMENT_MARKER,
  FORK_NOTE,
  MAX_STATUS_DESCRIPTION,
  code,
  commitStatus,
  headline,
  outdatedNote,
  renderPullComment,
  renderRunReport,
  type ArchReport,
} from "./report";

const MERGE = "1".repeat(40);
const HEAD = "2".repeat(40);
const BASE = "3".repeat(40);
const OLDER = "4".repeat(40);

function report(arch: "amd64" | "arm64", head: Record<string, number>, base: Record<string, Baseline>): ArchReport {
  return {
    run: {
      repository: "oxc-project/oxc",
      arch,
      sha: MERGE,
      headSha: HEAD,
      baseSha: BASE,
      prNumber: 123,
      url: `https://oxc-seabed.void.app/oxc-project/oxc/runs/${MERGE}?arch=${arch}`,
    },
    comparisons: [{ metric: "instructions", comparison: comparisonOf(head, base) }],
  };
}

function comparisonOf(head: Record<string, number>, base: Record<string, Baseline>): Comparison {
  return compare(new Map(Object.entries(head)), new Map(Object.entries(base)));
}

/** The report's only comparison. */
function only(archReport: ArchReport): Comparison {
  return archReport.comparisons[0].comparison;
}

const atBase = (value: number): Baseline => ({ value, sha: BASE, depth: 0 });

describe("headline", () => {
  it("counts each benchmark once across architectures", () => {
    const reports = [
      report("amd64", { parser: 1100, linter: 900 }, { parser: atBase(1000), linter: atBase(1000) }),
      report("arm64", { parser: 1100 }, { parser: atBase(1000) }),
    ];
    expect(headline(reports, 123)).toBe("Merging #123 will regress 1 benchmark and improve 1 benchmark.");
  });

  it("says when nothing changed beyond the threshold", () => {
    const reports = [report("amd64", { parser: 1001 }, { parser: atBase(1000) })];
    expect(headline(reports, 123)).toBe("Merging #123 will not change any benchmark by more than 1%.");
    expect(headline(reports, null)).toBe("No benchmark changed by more than 1%.");
  });

  it("explains a missing baseline", () => {
    expect(headline([report("amd64", { parser: 1 }, {})], 123)).toMatch(/^No baseline yet/);
  });
});

describe("renderPullComment", () => {
  it("puts every architecture in one table", () => {
    const comment = renderPullComment(123, [
      report(
        "amd64",
        { "parser[checker.ts]": 1_100_000, "a|b": 500, added: 7 },
        {
          "parser[checker.ts]": atBase(1_000_000),
          "a|b": atBase(500),
          gone: { value: 9, sha: OLDER, depth: 2 },
        },
      ),
      report("arm64", { "parser[checker.ts]": 990_000 }, { "parser[checker.ts]": atBase(1_000_000) }),
    ]);
    expect(comment.startsWith(COMMENT_MARKER)).toBe(true);
    expect(comment).toMatchSnapshot();
  });

  it("says there's no baseline when there are no reports, even for a newer commit", () => {
    const expected = [
      COMMENT_MARKER,
      "## Seabed instruction counts",
      "",
      "**No baseline yet: Seabed has no results for the base commit or its recent ancestors.**",
      "",
      "No baseline found.",
      "",
      "Full reports: ",
      "",
    ].join("\n");
    expect(renderPullComment(7, [])).toBe(expected);
    expect(renderPullComment(7, [], HEAD)).toBe(expected);
  });

  function many(nameLength: number, padding = "x"): ArchReport[] {
    const head: Record<string, number> = {};
    const base: Record<string, Baseline> = {};
    for (let index = 0; index < 2000; index++) {
      const name = `${index}-`.padEnd(nameLength, padding);
      head[name] = index % 2 === 0 ? 2000 : 1001;
      base[name] = atBase(1000);
    }
    return [report("amd64", head, base), report("arm64", head, base)];
  }

  it("caps each table and links to the full report", () => {
    const comment = renderPullComment(123, many(20));
    expect(comment).toContain("<details>");
    expect(comment).toContain("900 more in the full reports: 900 in [amd64](");
    expect(comment).toContain("950 more in the full reports: 950 in [amd64](");
    expect(comment.match(/<details>/g)).toHaveLength(1);
  });

  it("links a cut table to a report that has the omitted rows", () => {
    const names = Array.from({ length: 101 }, (_, index) => `bench-${index}`);
    const amd64 = report("amd64", {}, {});
    const cycles = comparisonOf(
      Object.fromEntries(names.map((name) => [name, 2000])),
      Object.fromEntries(names.map((name) => [name, atBase(1000)])),
    );
    const arm64 = report("arm64", { parser: 1000 }, { parser: atBase(1000) });
    const comment = renderPullComment(123, [
      { ...amd64, comparisons: [{ metric: "cycles", comparison: cycles }] },
      arm64,
    ]);
    // The table's first column is arm64's instructions, which has none of them.
    expect(comment).toContain(`1 more in the [full report](${amd64.run.url}&metric=cycles).`);
  });

  /** A report with one comparison per metric, each given as [measured, baseline] by benchmark. */
  function measured(metrics: Partial<Record<Metric, Record<string, [number, number]>>>): ArchReport {
    const comparisons = METRICS.flatMap((metric) => {
      const values = Object.entries(metrics[metric] ?? {});
      if (values.length === 0) return [];
      const head = Object.fromEntries(values.map(([name, [value]]) => [name, value]));
      const base = Object.fromEntries(values.map(([name, [, value]]) => [name, atBase(value)]));
      return [{ metric, comparison: comparisonOf(head, base) }];
    });
    return { ...report("amd64", {}, {}), comparisons };
  }

  const repeat = (count: number, values: [number, number]) =>
    Object.fromEntries(Array.from({ length: count }, (_, index) => [`bench-${index}`, values]));

  it("counts omitted rows for each report when no single one has them all", () => {
    const archReport = measured({
      instructions: { ...repeat(100, [2000, 1000]), parser: [1100, 1000], linter: [1000, 1000] },
      cycles: { parser: [1000, 1000], linter: [1200, 1000] },
    });
    const { url } = archReport.run;
    // Each report has both, but only one of them changed in it.
    expect(renderPullComment(123, [archReport])).toContain(
      `2 more in the full reports: 1 in [Instructions](${url}), 1 in [Estimated cycles](${url}&metric=cycles).`,
    );
  });

  it("links omitted rows that didn't change to a report that shows every row", () => {
    const archReport = measured({
      instructions: { parser: [1000, 1000] },
      cycles: { ...repeat(52, [1001, 1000]), linter: [1200, 1000] },
    });
    expect(renderPullComment(123, [archReport])).toContain(
      `2 more in the [full report](${archReport.run.url}&metric=cycles&filter=all).`,
    );
  });

  it("links omitted rows to every report that shows something about them", () => {
    const filler = repeat(150, [2000, 1000]);
    const archReport = measured({
      instructions: { ...filler, "z-mixed": [900, 1000], "z-new": [1000, 1000] },
      cycles: { "z-mixed": [1100, 1000] },
    });
    const { url } = archReport.run;
    expect(renderPullComment(123, [archReport])).toContain(
      `51 more in the full reports: 51 in [Instructions](${url}), 1 in [Estimated cycles](${url}&metric=cycles).`,
    );

    // New in one metric and the same as before in another: only the first has anything to show.
    const moved = measured({ instructions: repeat(51, [1000, 1000]), cycles: { linter: [1200, 1000] } });
    const fresh = compare(new Map(Object.keys(repeat(51, [0, 0])).map((name) => [name, 7])), new Map());
    const withNew = { ...moved, comparisons: [...moved.comparisons, { metric: "peak" as const, comparison: fresh }] };
    expect(renderPullComment(123, [withNew])).toContain(`1 more in the [full report](${url}&metric=peak&filter=all).`);
  });

  it("links to the unchanged rows that a compact comment leaves out", () => {
    const long = Object.fromEntries(
      Array.from({ length: 100 }, (_, index) => [`${index}-`.padEnd(1000, "x"), [2000, 1000] as [number, number]]),
    );
    const archReport = measured({
      instructions: { ...long, parser: [1001, 1000] },
      cycles: { ...long, linter: [1001, 1000] },
    });
    const { url } = archReport.run;
    const comment = renderPullComment(123, [archReport]);
    expect(comment).not.toContain("<details>");
    expect(comment).toContain(
      `2 unchanged benchmarks in the full reports: 1 in [Instructions](${url}&filter=all), 1 in [Estimated cycles](${url}&metric=cycles&filter=all).`,
    );
  });

  it("counts rows that didn't move instead of listing them", () => {
    const head = { parser: 1100, linter: 1000, minifier: 1000, printer: 1002 };
    const base = { parser: atBase(1000), linter: atBase(1000), minifier: atBase(1000), printer: atBase(1000) };
    const comment = renderPullComment(123, [report("amd64", head, base)]);
    expect(comment).toContain("<details><summary>3 unchanged benchmarks</summary>");
    expect(comment).toContain("| `printer` | 1,000 | 1,002 | +0.20% |");
    expect(comment).not.toContain("`linter`");
    expect(comment).toContain("2 other benchmarks didn't change.");

    const still = renderPullComment(123, [report("amd64", { ...head, printer: 1000 }, base)]);
    expect(still).not.toContain("<details>");
    expect(still).toContain("3 benchmarks didn't change.");
  });

  it("notes when the pull request has a newer commit without results", () => {
    const reports = [report("amd64", { parser: 1000 }, { parser: atBase(1000) })];
    expect(renderPullComment(123, reports)).not.toContain("Outdated");
    expect(renderPullComment(123, reports, OLDER)).toContain(outdatedNote("oxc-project/oxc", OLDER));
  });

  it("drops the collapsed tables when the comment would still be too long", () => {
    // Escaping doubles each "|", so these rows are as long as a comment row gets.
    const comment = renderPullComment(123, many(200, "|"));
    expect(comment.length).toBeLessThan(65_536);
    expect(comment).not.toContain("<details>");
    expect(comment).toContain("900 more in the full reports: 900 in [amd64](");
  });

  it("lists fewer changed rows when they alone would be too long", () => {
    const [amd64, arm64] = many(200, "|").map((archReport) => ({
      ...archReport,
      comparisons: METRICS.map((metric) => ({ metric, comparison: only(archReport) })),
    }));
    const comment = renderPullComment(123, [amd64, arm64]);
    expect(comment.length).toBeLessThan(65_536);
    expect(comment).toMatch(/9\d\d more in the full reports: 9\d\d in \[Instructions amd64\]/);
    expect(comment).toContain("🔴 **+100.00%** (1K → 2K)");
  });
});

describe("renderRunReport", () => {
  it("shows the baseline gap for a push", () => {
    const pushReport: ArchReport = {
      run: { ...report("amd64", {}, {}).run, prNumber: null, headSha: null },
      comparisons: [
        {
          metric: "instructions",
          comparison: compare(new Map([["parser", 100]]), new Map([["parser", { value: 100, sha: OLDER, depth: 2 }]])),
        },
      ],
    };
    const markdown = renderRunReport(pushReport);
    expect(markdown).toContain("## Seabed instruction counts\n");
    expect(markdown).toContain(`Measured [\`1111111\`](https://github.com/oxc-project/oxc/commit/${MERGE})`);
    expect(markdown).toContain("(2 commits before the base)");
    expect(markdown).toContain("| Benchmark | Baseline | Measured | Change |");
  });
});

describe("measured commits", () => {
  it("names each architecture's commit when they differ", () => {
    const amd64 = report("amd64", { parser: 1000 }, { parser: atBase(1000) });
    const arm64 = report("arm64", { parser: 1000 }, { parser: atBase(1000) });
    const stale = { ...arm64, run: { ...arm64.run, headSha: OLDER } };
    const comment = renderPullComment(123, [amd64, stale]);
    expect(comment).toContain("Measured [`2222222`]");
    expect(comment).toContain(") on amd64.<br>");
    expect(comment).toContain("Measured [`4444444`]");
  });
});

describe("commitStatus", () => {
  it("fails only on regressions", () => {
    const regressed = report("amd64", { parser: 1100, linter: 900 }, { parser: atBase(1000), linter: atBase(1000) });
    expect(commitStatus([{ metric: "instructions", summary: only(regressed).summary }])).toEqual({
      state: "failure",
      description: "1 regressed, 1 improved, geomean -0.50%",
    });
    const quiet = report("amd64", { parser: 1000 }, { parser: atBase(1000) });
    expect(commitStatus([{ metric: "instructions", summary: only(quiet).summary }])).toEqual({
      state: "success",
      description: "No changes over 1%, geomean ±0.00%",
    });
    expect(
      commitStatus([{ metric: "instructions", summary: only(report("amd64", { parser: 1 }, {})).summary }]).description,
    ).toBe("No baseline yet");
  });
});

describe("cycles", () => {
  function withCycles(arch: "amd64" | "arm64"): ArchReport {
    const instructions = report(arch, { parser: 1000, linter: 900 }, { parser: atBase(1000), linter: atBase(1000) });
    return {
      ...instructions,
      comparisons: [
        ...instructions.comparisons,
        {
          metric: "cycles",
          comparison: comparisonOf({ parser: 1500, linter: 1400 }, { parser: atBase(1400), linter: atBase(1400) }),
        },
      ],
    };
  }

  it("puts every metric in one table", () => {
    const comment = renderPullComment(123, [withCycles("amd64"), withCycles("arm64")]);
    expect(comment).toContain("Seabed instruction counts and estimated cycles");
    expect(comment).toContain(
      "| Benchmark | Instructions amd64 | Instructions arm64 | Estimated cycles amd64 | Estimated cycles arm64 |",
    );
    expect(comment).toContain("&metric=cycles");
    expect(comment).toMatchSnapshot();
  });

  it("leaves the architecture out when only one reported", () => {
    const comment = renderPullComment(123, [withCycles("amd64")]);
    expect(comment).toContain("| Benchmark | Instructions | Estimated cycles |");
    expect(comment).not.toContain("amd64 ");
    expect(comment).toMatchSnapshot();
  });

  it("names a run's architecture when it isn't amd64", () => {
    expect(renderRunReport(withCycles("arm64"))).toContain("## Seabed instruction counts and estimated cycles (arm64)");
  });

  it("counts a benchmark once when several metrics changed", () => {
    expect(headline([withCycles("amd64")], 123)).toBe(
      "Merging #123 will regress 1 benchmark (estimated cycles) and improve 1 benchmark (instruction counts).",
    );
  });

  it("explains cycles that moved while instructions didn't", () => {
    const instructions = comparisonOf({ parser: 1000 }, { parser: atBase(1000) });
    const cycles = discountCycles(comparisonOf({ parser: 1030 }, { parser: atBase(1000) }), instructions);
    const archReport: ArchReport = {
      run: report("amd64", {}, {}).run,
      comparisons: [
        { metric: "instructions", comparison: instructions },
        { metric: "cycles", comparison: cycles },
      ],
    };
    const comment = renderPullComment(123, [archReport]);
    expect(comment).toContain("not change any benchmark by more than 1%, apart from noise in estimated cycles.**");
    expect(comment).toContain("> Estimated cycles moved by 1% to 5% on 1 benchmark whose instructions didn't change.");
    expect(comment).toContain("| `parser` | ±0.00% | +3.00% |");
    expect(
      commitStatus(archReport.comparisons.map(({ metric, comparison }) => ({ metric, summary: comparison.summary }))),
    ).toMatchObject({ state: "success", description: expect.stringContaining("+3.00%") });
  });

  it("titles a run that measured only cycles", () => {
    const run = report("amd64", {}, {}).run;
    const markdown = renderRunReport({
      run,
      comparisons: [{ metric: "cycles", comparison: comparisonOf({ parser: 100 }, { parser: atBase(100) }) }],
    });
    expect(markdown).toContain("## Seabed estimated cycles\n");
  });

  it("fails the status when any metric regressed", () => {
    const [instructions, cycles] = withCycles("amd64").comparisons;
    expect(
      commitStatus([
        { metric: instructions.metric, summary: instructions.comparison.summary },
        { metric: cycles.metric, summary: cycles.comparison.summary },
      ]),
    ).toEqual({
      state: "failure",
      description: "instructions: 1 improved, geomean -5.13%; cycles: 1 regressed, geomean +3.51%",
    });
  });
});

describe("file sizes", () => {
  it("lists three metrics in the title and gives sizes their own table", () => {
    const instructions = report("amd64", { parser: 1000 }, { parser: atBase(1000) });
    const withSizes: ArchReport = {
      ...instructions,
      comparisons: [
        ...instructions.comparisons,
        { metric: "cycles", comparison: comparisonOf({ parser: 1400 }, { parser: atBase(1400) }) },
        { metric: "size", comparison: comparisonOf({ oxlint: 10_300_000 }, { oxlint: atBase(10_000_000) }) },
      ],
    };
    const comment = renderPullComment(123, [withSizes]);
    expect(comment).toContain("## Seabed instruction counts, estimated cycles, and file sizes\n");
    expect(comment).toContain("| Benchmark | Instructions | Estimated cycles |");
    expect(comment).toContain("| File | Baseline | Measured | Change |");
    expect(comment).toContain("| `oxlint` | 10,000,000 | 10,300,000 | 🔴 **+3.00%** |");
    expect(comment).toContain("will regress 1 benchmark (file sizes).");
    expect(comment).toContain("&metric=size");
  });

  it("shows exact byte counts for a run that measured only sizes", () => {
    const run = report("amd64", {}, {}).run;
    const markdown = renderRunReport({
      run,
      comparisons: [
        { metric: "size", comparison: comparisonOf({ oxlint: 10_050_000 }, { oxlint: atBase(10_000_000) }) },
      ],
    });
    expect(markdown).toContain("## Seabed file sizes\n");
    expect(markdown).toContain("Compared with [`3333333`]");
    expect(markdown).toContain("| `oxlint` | 10,000,000 | 10,050,000 | +0.50% |");
  });

  it("names the previous run on the default branch as the baseline of a release", () => {
    const run = { ...report("amd64", {}, {}).run, prNumber: null, headSha: null, baseSha: null, sha: HEAD };
    const previous: Baseline = { value: 10_000_000, sha: OLDER, depth: null };
    const markdown = renderRunReport({
      run,
      comparisons: [
        { metric: "size", comparison: comparisonOf({ "oxlint.node": 10_200_000 }, { "oxlint.node": previous }) },
      ],
    });
    expect(markdown).toContain(
      "Compared with [`4444444`](https://github.com/oxc-project/oxc/commit/4444444444444444444444444444444444444444) (the previous run on the default branch that measured them).",
    );
    expect(markdown).toContain("| `oxlint.node` | 10,000,000 | 10,200,000 | 🔴 **+2.00%** |");
  });
});

describe("runs from forks", () => {
  it("notes that a fork's counts never become a baseline", () => {
    const trusted = report("amd64", { parser: 1100 }, { parser: atBase(1000) });
    const fork: ArchReport = { ...trusted, run: { ...trusted.run, trusted: false } };
    expect(renderPullComment(123, [trusted])).not.toContain(FORK_NOTE);
    expect(renderPullComment(123, [fork])).toContain(FORK_NOTE);
    expect(renderRunReport(fork)).toContain(FORK_NOTE);
  });
});

describe("memory", () => {
  function withMemory(): ArchReport {
    const instructions = report("amd64", { parser: 1000 }, { parser: atBase(1000) });
    return {
      ...instructions,
      comparisons: [
        ...instructions.comparisons,
        { metric: "cycles", comparison: comparisonOf({ parser: 1500 }, { parser: atBase(1500) }) },
        { metric: "memory", comparison: comparisonOf({ parser: 2_400_000 }, { parser: atBase(2_000_000) }) },
        { metric: "allocations", comparison: comparisonOf({ parser: 3 }, { parser: atBase(0) }) },
      ],
    };
  }

  it("lists every metric in the title and the table", () => {
    const comment = renderPullComment(123, [withMemory()]);
    expect(comment).toContain("Seabed instruction counts, estimated cycles, peak memory, and allocation counts");
    expect(comment).toContain("| Benchmark | Instructions | Estimated cycles | Peak memory (bytes) | Allocations |");
    expect(comment).toContain("🔴 **+∞** (0 → 3)");
    expect(comment).toContain("&metric=memory");
  });

  it("keeps a status for four metrics within GitHub's limit", () => {
    const status = commitStatus(
      withMemory().comparisons.map(({ metric, comparison }) => ({ metric, summary: comparison.summary })),
    );
    expect(status).toEqual({ state: "failure", description: "memory: 1 regressed; allocations: 1 regressed" });
    expect(status.description.length).toBeLessThanOrEqual(MAX_STATUS_DESCRIPTION);
  });
});

describe("code", () => {
  it("wraps plain names in backticks and escapes pipes", () => {
    expect(code("parser[a|b]")).toBe("`parser[a\\|b]`");
  });

  it("fences names holding backticks with a longer run", () => {
    expect(code("a`b")).toBe("`` a`b ``");
    expect(code("x```y")).toBe("```` x```y ````");
  });
});
