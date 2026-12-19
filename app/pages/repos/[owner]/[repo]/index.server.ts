import { defineHandler, defineHead, type InferProps } from "void";
import type { PageParams } from "void/routes";
import { z } from "zod";
import { normalizeSummaries, type Summaries } from "../../../../src/compare";
import { ARCHES, METRICS, type Arch } from "../../../../src/constants";
import { mainTrend, recentMainRuns, recentPullRuns } from "../../../../src/runs";

export const query = z.object({
  arch: z.enum(ARCHES).default("amd64"),
  metric: z.enum(METRICS).default("instructions"),
});

export type Props = InferProps<typeof loader>;

const MAX_PULLS = 30;
/** Pushes to main shown in each benchmark's chart. */
const TREND_PUSHES = 200;

export const loader = defineHandler.withValidator({ query })(async (c, { query }) => {
  const { owner, repo } = c.req.param() as PageParams<"/repos/[owner]/[repo]">;
  const repository = `${owner}/${repo}`;
  const { arch, metric } = query;
  const [mainRuns, pullRuns, trend] = await Promise.all([
    recentMainRuns(repository, 20),
    recentPullRuns(repository, 2 * MAX_PULLS),
    mainTrend(repository, arch, metric, TREND_PUSHES),
  ]);
  if (mainRuns.length === 0 && pullRuns.length === 0) return c.notFound();

  const pulls = new Map<number, { prNumber: number; updatedAt: number; headSha: string | null; arches: PullArch[] }>();
  for (const run of pullRuns) {
    const prNumber = run.prNumber!;
    const pull = pulls.get(prNumber) ?? { prNumber, updatedAt: run.updatedAt, headSha: run.headSha, arches: [] };
    pull.updatedAt = Math.max(pull.updatedAt, run.updatedAt);
    pull.arches.push({
      arch: run.arch,
      sha: run.sha,
      summaries: run.summary === null ? null : normalizeSummaries(run.summary),
    });
    pulls.set(prNumber, pull);
  }

  return {
    owner,
    repo,
    repository,
    arch,
    metric,
    commits: trend.commits,
    trends: trend.trends,
    pulls: [...pulls.values()].slice(0, MAX_PULLS).map((pull) => ({
      ...pull,
      arches: pull.arches.sort((a, b) => a.arch.localeCompare(b.arch)),
    })),
    mainRuns: mainRuns.map((run) => ({
      sha: run.sha,
      arch: run.arch,
      createdAt: run.createdAt,
      summaries: run.summary === null ? null : normalizeSummaries(run.summary),
    })),
  };
});

interface PullArch {
  arch: Arch;
  sha: string;
  summaries: Summaries | null;
}

export const head = defineHead<Props>((_c, props) => ({ title: `${props.repository} · Seabed` }));
