import { defineHandler } from "void";
import { z } from "zod";
import { ARCHES } from "../../../../../../../src/constants";
import { runContext, runUrl } from "../../../../../../../src/publish";
import { renderRunReport } from "../../../../../../../src/report";
import { loadComparison, runsForCommit } from "../../../../../../../src/runs";

export const GET = defineHandler.withValidator({ query: z.object({ arch: z.enum(ARCHES).optional() }) })(async (
  c,
  { query },
) => {
  const { owner, repo, sha } = c.req.param();
  const repository = `${owner}/${repo}`;
  const runs = await runsForCommit(repository, sha);
  const run = runs.find((candidate) => query.arch === undefined || candidate.arch === query.arch);
  if (run === undefined) return c.json({ error: "No results for this commit" }, 404);

  const origin = new URL(c.req.url).origin;
  const comparison = await loadComparison(run);
  return c.json({
    repository,
    sha: run.sha,
    arch: run.arch,
    prNumber: run.prNumber,
    headSha: run.headSha,
    baseSha: run.baseSha,
    url: runUrl(origin, run),
    summary: comparison.summary,
    rows: comparison.rows,
    markdown: renderRunReport({ run: runContext(run, origin), comparison }),
  });
});
