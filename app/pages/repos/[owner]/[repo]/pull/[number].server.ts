import { defineHandler } from "void";
import { routeUrl, type PageParams } from "void/routes";
import { latestPullRuns } from "../../../../../src/runs";

/** A pull request's page is its latest run; this loader always redirects. */
export const loader = defineHandler(async (c) => {
  const { owner, repo, number } = c.req.param() as PageParams<"/repos/[owner]/[repo]/pull/[number]">;
  if (!/^\d+$/.test(number)) return c.notFound();
  const [run] = await latestPullRuns(`${owner}/${repo}`, Number(number));
  if (run === undefined) return c.notFound();
  return c.redirect(
    routeUrl("/repos/[owner]/[repo]/runs/[sha]", { params: { owner, repo, sha: run.sha }, query: { arch: run.arch } }),
  );
});
