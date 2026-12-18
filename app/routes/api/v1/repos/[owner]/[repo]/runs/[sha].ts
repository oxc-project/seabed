import { defineHandler } from "void";
import { z } from "zod";
import { ARCHES, METRICS } from "../../../../../../../src/constants";
import { runContext, runUrl } from "../../../../../../../src/publish";
import { renderRunReport } from "../../../../../../../src/report";
import { loadComparisons, runsForCommit } from "../../../../../../../src/runs";

export const GET = defineHandler.withValidator({
  query: z.object({ arch: z.enum(ARCHES).optional(), metric: z.enum(METRICS).optional() }),
})(async (c, { query }) => {
  const { owner, repo, sha } = c.req.param();
  const repository = `${owner}/${repo}`;
  const runs = await runsForCommit(repository, sha);
  const run = runs.find((candidate) => query.arch === undefined || candidate.arch === query.arch);
  if (run === undefined) return c.json({ error: "No results for this commit" }, 404);

  const origin = new URL(c.req.url).origin;
  const all = await loadComparisons(run);
  const comparisons = query.metric === undefined ? all : all.filter(({ metric }) => metric === query.metric);
  const [selected] = comparisons;
  if (selected === undefined) return c.json({ error: `No ${query.metric} results for this commit` }, 404);
  const { metric, comparison } = selected;
  return c.json({
    repository,
    sha: run.sha,
    arch: run.arch,
    prNumber: run.prNumber,
    headSha: run.headSha,
    baseSha: run.baseSha,
    url: runUrl(origin, run),
    /** The metrics this run measured. `summary` and `rows` describe `metric`, the first of them unless `?metric=` picks one. */
    metrics: all.map((entry) => ({ metric: entry.metric, summary: entry.comparison.summary })),
    metric,
    summary: comparison.summary,
    rows: comparison.rows,
    markdown: renderRunReport({ run: runContext(run, origin), comparisons }),
  });
});
