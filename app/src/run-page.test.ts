import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import type { Props } from "../pages/repos/[owner]/[repo]/runs/[sha].server";
import RunPage from "../pages/repos/[owner]/[repo]/runs/[sha]";
import { THRESHOLD, compare } from "./compare";

describe("run page", () => {
  function render(showAll: boolean): string {
    const base = { value: 1000, sha: "3".repeat(40), depth: 0 };
    const props: Props = {
      owner: "oxc-project",
      repo: "oxc",
      repository: "oxc-project/oxc",
      run: {
        sha: "1".repeat(40),
        arch: "amd64",
        event: "pull_request",
        ref: "refs/pull/7/merge",
        prNumber: 7,
        headSha: "2".repeat(40),
        baseSha: base.sha,
        createdAt: 0,
        updatedAt: 0,
      },
      arches: ["amd64"],
      metric: "instructions",
      metrics: ["instructions"],
      comparison: compare(
        new Map([
          ["parser", 2000],
          ["linter", 1001],
        ]),
        new Map([
          ["parser", base],
          ["linter", base],
        ]),
      ),
      threshold: THRESHOLD,
      showAll,
    };
    return renderToStaticMarkup(createElement(RunPage, props));
  }

  it("opens with the changed benchmarks unless the link asks for all", () => {
    expect(render(false)).toContain("parser");
    expect(render(false)).not.toContain("linter");
    expect(render(true)).toContain("parser");
    expect(render(true)).toContain("linter");
  });
});
