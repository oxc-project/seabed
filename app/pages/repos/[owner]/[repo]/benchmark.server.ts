import { defineHandler, defineHead, type InferProps } from "void";
import type { PageParams } from "void/routes";
import { z } from "zod";
import { ARCHES, MAX_BENCHMARK_NAME_LENGTH } from "../../../../src/constants";
import { benchmarkHistory } from "../../../../src/runs";

export const query = z.object({
  name: z.string().min(1).max(MAX_BENCHMARK_NAME_LENGTH),
  arch: z.enum(ARCHES).default("amd64"),
});

export type Props = InferProps<typeof loader>;

const MAX_POINTS = 200;

export const loader = defineHandler.withValidator({ query })(async (c, { query }) => {
  const { owner, repo } = c.req.param() as PageParams<"/repos/[owner]/[repo]/benchmark">;
  const repository = `${owner}/${repo}`;
  const points = await benchmarkHistory(repository, query.arch, query.name, MAX_POINTS);
  return { owner, repo, repository, name: query.name, arch: query.arch, points, limit: MAX_POINTS };
});

export const head = defineHead<Props>((_c, { name, arch, repository }) => ({
  title: `${name} (${arch}) · ${repository} · Seabed`,
}));
