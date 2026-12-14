import { Link } from "@void/react";
import { routeUrl } from "void/routes";
import { ARCHES } from "../../../../src/constants";
import { HistoryChart } from "../../../../src/components/HistoryChart";
import { formatTime } from "../../../../src/components/time";
import { formatChange, formatCount, shortSha } from "../../../../src/format";
import type { Props } from "./benchmark.server";

export default function BenchmarkPage({ owner, repo, repository, name, arch, points, limit }: Props) {
  const newestFirst = points.map((point, index) => ({ point, previous: points[index - 1] })).reverse();
  return (
    <>
      <p className="lede" style={{ marginBottom: 4 }}>
        <Link href={routeUrl("/repos/[owner]/[repo]", { params: { owner, repo } })}>{repository}</Link>
      </p>
      <h1>
        <span className="mono">{name}</span>
      </h1>
      <p className="lede">
        {arch} instruction counts on main, from the last {limit} pushes with results.
      </p>

      <nav className="tabs" aria-label="Architecture">
        {ARCHES.map((candidate) => (
          <Link
            key={candidate}
            className="tab"
            aria-current={candidate === arch ? "page" : undefined}
            href={routeUrl("/repos/[owner]/[repo]/benchmark", {
              params: { owner, repo },
              query: { name, arch: candidate },
            })}
          >
            {candidate}
          </Link>
        ))}
      </nav>

      {points.length === 0 ? (
        <div className="card">
          <p className="empty">No {arch} results for this benchmark from pushes to main yet.</p>
        </div>
      ) : (
        <>
          <HistoryChart points={points} label={`${name} instruction counts on ${arch}, ${points.length} commits`} />
          <h2>Data</h2>
          <div className="card table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Commit</th>
                  <th className="num">Uploaded</th>
                  <th className="num">Instructions</th>
                  <th className="num">Change</th>
                </tr>
              </thead>
              <tbody>
                {newestFirst.map(({ point, previous }) => (
                  <tr key={point.sha}>
                    <td>
                      <Link
                        className="mono"
                        href={routeUrl("/repos/[owner]/[repo]/runs/[sha]", {
                          params: { owner, repo, sha: point.sha },
                          query: { arch },
                        })}
                      >
                        {shortSha(point.sha)}
                      </Link>
                    </td>
                    <td className="num muted">{formatTime(point.createdAt)}</td>
                    <td className="num">{formatCount(point.instructions)}</td>
                    <td className="num muted">
                      {previous === undefined
                        ? ""
                        : formatChange((point.instructions - previous.instructions) / previous.instructions)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}
