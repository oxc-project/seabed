import { defineHandler, defineHead, type InferProps } from "void";
import type { PageParams } from "void/routes";
import { z } from "zod";
import { normalizeSummaries } from "../../../../src/compare";
import { ARCHES, METRICS } from "../../../../src/constants";
import { mainTrend, recentMainRuns, recentPullRuns } from "../../../../src/runs";

export const query = z.object({
  arch: z.enum(ARCHES).default("amd64"),
  metric: z.enum(METRICS).default("instructions"),
});

export type Props = InferProps<typeof loader>;

/** Pushes to main shown in each benchmark's chart. */
const TREND_PUSHES = 200;

export const loader = defineHandler.withValidator({ query })(async (c, { query }) => {
  const { owner, repo } = c.req.param() as PageParams<"/repos/[owner]/[repo]">;
  const repository = `${owner}/${repo}`;
  const { arch, metric } = query;
  const [mainRuns, trend] = await Promise.all([
    recentMainRuns(repository, 20),
    mainTrend(repository, arch, metric, TREND_PUSHES),
  ]);
  // A repository with only pull request runs so far still has a page, with empty main-branch sections.
  if (mainRuns.length === 0 && (await recentPullRuns(repository, 1)).length === 0) return c.notFound();

  return {
    owner,
    repo,
    repository,
    arch,
    metric,
    commits: trend.commits,
    trends: trend.trends,
    mainRuns: mainRuns.map((run) => ({
      sha: run.sha,
      arch: run.arch,
      createdAt: run.createdAt,
      summaries: run.summary === null ? null : normalizeSummaries(run.summary),
    })),
  };
});

export const head = defineHead<Props>((_c, props) => ({ title: `${props.repository} · Seabed` }));
