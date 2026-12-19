import { defineHandler, defineHead, type InferProps } from "void";
import type { PageParams } from "void/routes";
import { z } from "zod";
import { ARCHES, MAX_BENCHMARK_NAME_LENGTH, METRICS } from "../../../../src/constants";
import { benchmarkHistory } from "../../../../src/runs";

export const query = z.object({
  name: z.string().min(1).max(MAX_BENCHMARK_NAME_LENGTH),
  arch: z.enum(ARCHES).default("amd64"),
  metric: z.enum(METRICS).default("instructions"),
});

export type Props = InferProps<typeof loader>;

const MAX_POINTS = 200;

export const loader = defineHandler.withValidator({ query })(async (c, { query }) => {
  const { owner, repo } = c.req.param() as PageParams<"/repos/[owner]/[repo]/benchmark">;
  const repository = `${owner}/${repo}`;
  const points = await benchmarkHistory(repository, query.arch, query.name, query.metric, MAX_POINTS);
  const { name, arch, metric } = query;
  return { owner, repo, repository, name, arch, metric, points, limit: MAX_POINTS };
});

export const head = defineHead<Props>((_c, { name, arch, metric, repository }) => ({
  title: `${name} (${arch}${metric === "instructions" ? "" : `, ${metric}`}) · ${repository} · Seabed`,
}));
