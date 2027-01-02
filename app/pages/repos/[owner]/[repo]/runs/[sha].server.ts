import { defineHandler, defineHead, type InferProps } from "void";
import type { PageParams } from "void/routes";
import { z } from "zod";
import { THRESHOLD } from "../../../../../src/compare";
import { ARCHES, METRICS } from "../../../../../src/constants";
import { loadComparison, measuredMetrics, runsForCommit } from "../../../../../src/runs";
import { shortSha } from "../../../../../src/format";

export const query = z.object({
  arch: z.enum(ARCHES).optional(),
  metric: z.enum(METRICS).optional(),
  /** Comments link here for benchmarks that didn't change, which the page otherwise hides at first. */
  filter: z.enum(["all"]).optional(),
});

export type Props = InferProps<typeof loader>;

export const loader = defineHandler.withValidator({ query })(async (c, { query }) => {
  const { owner, repo, sha } = c.req.param() as PageParams<"/repos/[owner]/[repo]/runs/[sha]">;
  const repository = `${owner}/${repo}`;
  const runs = await runsForCommit(repository, sha);
  const run = runs.find((candidate) => query.arch === undefined || candidate.arch === query.arch);
  if (run === undefined) return c.notFound();

  const metrics = await measuredMetrics(run.id);
  const metric = query.metric ?? metrics[0];
  if (!metrics.includes(metric)) return c.notFound();
  const comparison = await loadComparison(run, metric);
  return {
    owner,
    repo,
    repository,
    run: {
      sha: run.sha,
      arch: run.arch,
      event: run.event,
      ref: run.ref,
      prNumber: run.prNumber,
      headSha: run.headSha,
      baseSha: run.baseSha,
      createdAt: run.createdAt,
      updatedAt: run.updatedAt,
    },
    arches: runs.map((candidate) => candidate.arch),
    metric,
    metrics,
    comparison,
    threshold: THRESHOLD,
    showAll: query.filter === "all",
  };
});

export const head = defineHead<Props>((_c, { repository, run }) => ({
  title: `${run.prNumber === null ? shortSha(run.sha) : `#${run.prNumber}`} (${run.arch}) · ${repository} · Seabed`,
}));
