import { defineHandler, defineHead, type InferProps } from "void";
import type { PageParams } from "void/routes";
import { normalizeSummaries, type Summaries } from "../../../../src/compare";
import type { Arch } from "../../../../src/constants";
import { recentMainRuns, recentPullRuns } from "../../../../src/runs";

export type Props = InferProps<typeof loader>;

const MAX_PULLS = 30;

export const loader = defineHandler(async (c) => {
  const { owner, repo } = c.req.param() as PageParams<"/repos/[owner]/[repo]">;
  const repository = `${owner}/${repo}`;
  const [mainRuns, pullRuns] = await Promise.all([
    recentMainRuns(repository, 20),
    recentPullRuns(repository, 2 * MAX_PULLS),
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
