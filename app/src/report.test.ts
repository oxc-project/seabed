import { describe, expect, it } from "vite-plus/test";
import { compare, type Baseline } from "./compare";
import { COMMENT_MARKER, commitStatus, headline, renderPullComment, renderRunReport, type ArchReport } from "./report";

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
    comparison: compare(new Map(Object.entries(head)), new Map(Object.entries(base))),
  };
}

const atBase = (instructions: number): Baseline => ({ instructions, sha: BASE, depth: 0 });

describe("headline", () => {
  it("counts each benchmark once across architectures", () => {
    const reports = [
      report("amd64", { parser: 1100, linter: 900 }, { parser: atBase(1000), linter: atBase(1000) }),
      report("arm64", { parser: 1100 }, { parser: atBase(1000) }),
    ];
    expect(headline(reports, 123)).toBe("Merging #123 will regress 1 benchmark and improve 1.");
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
  it("renders a section for each architecture", () => {
    const comment = renderPullComment(123, [
      report(
        "amd64",
        { "parser[checker.ts]": 1_100_000, "a|b": 500, added: 7 },
        {
          "parser[checker.ts]": atBase(1_000_000),
          "a|b": atBase(500),
          gone: { instructions: 9, sha: OLDER, depth: 2 },
        },
      ),
      report("arm64", { "parser[checker.ts]": 990_000 }, { "parser[checker.ts]": atBase(1_000_000) }),
    ]);
    expect(comment.startsWith(COMMENT_MARKER)).toBe(true);
    expect(comment).toMatchSnapshot();
  });

  function many(nameLength: number): ArchReport[] {
    const head: Record<string, number> = {};
    const base: Record<string, Baseline> = {};
    for (let index = 0; index < 2000; index++) {
      const name = `${index}-`.padEnd(nameLength, "x");
      head[name] = index % 2 === 0 ? 2000 : 1000;
      base[name] = atBase(1000);
    }
    return [report("amd64", head, base), report("arm64", head, base)];
  }

  it("caps each table and links to the full report", () => {
    const comment = renderPullComment(123, many(20));
    expect(comment).toContain("<details>");
    expect(comment).toContain("900 more in the [full report]");
    expect(comment).toContain("950 more in the [full report]");
  });

  it("drops the collapsed tables when the comment would still be too long", () => {
    const comment = renderPullComment(123, many(200));
    expect(comment.length).toBeLessThan(65_536);
    expect(comment).not.toContain("<details>");
    expect(comment).toContain("900 more in the [full report]");
  });
});

describe("renderRunReport", () => {
  it("shows the baseline gap for a push", () => {
    const pushReport: ArchReport = {
      run: { ...report("amd64", {}, {}).run, prNumber: null, headSha: null },
      comparison: compare(
        new Map([["parser", 100]]),
        new Map([["parser", { instructions: 100, sha: OLDER, depth: 2 }]]),
      ),
    };
    const markdown = renderRunReport(pushReport);
    expect(markdown).toContain("## Seabed instruction counts (amd64)");
    expect(markdown).toContain(`Measured [\`1111111\`](https://github.com/oxc-project/oxc/commit/${MERGE})`);
    expect(markdown).toContain("(2 commits before the base)");
  });
});

describe("commitStatus", () => {
  it("fails only on regressions", () => {
    const regressed = report("amd64", { parser: 1100, linter: 900 }, { parser: atBase(1000), linter: atBase(1000) });
    expect(commitStatus(regressed.comparison.summary)).toEqual({
      state: "failure",
      description: "1 regressed, 1 improved, geomean -0.50%",
    });
    const quiet = report("amd64", { parser: 1000 }, { parser: atBase(1000) });
    expect(commitStatus(quiet.comparison.summary)).toEqual({
      state: "success",
      description: "No changes over 1%, geomean ±0.00%",
    });
    expect(commitStatus(report("amd64", { parser: 1 }, {}).comparison.summary).description).toBe("No baseline yet");
  });
});
