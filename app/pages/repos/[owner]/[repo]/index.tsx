import { Link } from "@void/react";
import { routeUrl } from "void/routes";
import { SummaryChips } from "../../../../src/components/Summary";
import { formatTime } from "../../../../src/components/time";
import { shortSha } from "../../../../src/format";
import type { Props } from "./index.server";

export default function RepositoryPage({ owner, repo, repository, pulls, mainRuns }: Props) {
  return (
    <>
      <h1>{repository}</h1>
      <p className="lede">
        <a href={`https://github.com/${repository}`}>View on GitHub</a>
      </p>

      <h2>Pull requests</h2>
      <div className="card">
        {pulls.length === 0 ? (
          <p className="empty">No pull request results yet.</p>
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Pull request</th>
                  <th>Architecture</th>
                  <th>Compared with base</th>
                  <th className="num">Updated</th>
                </tr>
              </thead>
              <tbody>
                {pulls.flatMap((pull) =>
                  pull.arches.map((run, index) => (
                    <tr key={`${pull.prNumber}-${run.arch}`}>
                      <td>
                        {index === 0 && (
                          <Link
                            href={routeUrl("/repos/[owner]/[repo]/pull/[number]", {
                              params: { owner, repo, number: pull.prNumber },
                            })}
                          >
                            #{pull.prNumber}
                          </Link>
                        )}
                      </td>
                      <td>
                        <Link
                          href={routeUrl("/repos/[owner]/[repo]/runs/[sha]", {
                            params: { owner, repo, sha: run.sha },
                            query: { arch: run.arch },
                          })}
                        >
                          {run.arch}
                        </Link>
                      </td>
                      <td>
                        <SummaryChips summaries={run.summaries} />
                      </td>
                      <td className="num muted">{index === 0 ? formatTime(pull.updatedAt) : ""}</td>
                    </tr>
                  )),
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <h2>Main branch</h2>
      <div className="card">
        {mainRuns.length === 0 ? (
          <p className="empty">No results from pushes to main yet.</p>
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Commit</th>
                  <th>Architecture</th>
                  <th>Compared with previous</th>
                  <th className="num">Uploaded</th>
                </tr>
              </thead>
              <tbody>
                {mainRuns.map((run) => (
                  <tr key={`${run.sha}-${run.arch}`}>
                    <td>
                      <Link
                        className="mono"
                        href={routeUrl("/repos/[owner]/[repo]/runs/[sha]", {
                          params: { owner, repo, sha: run.sha },
                          query: { arch: run.arch },
                        })}
                      >
                        {shortSha(run.sha)}
                      </Link>
                    </td>
                    <td>{run.arch}</td>
                    <td>
                      <SummaryChips summaries={run.summaries} />
                    </td>
                    <td className="num muted">{formatTime(run.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
