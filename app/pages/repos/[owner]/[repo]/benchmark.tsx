import { Link } from "@void/react";
import { routeUrl } from "void/routes";
import { ARCHES, METRICS, type Arch, type Metric } from "../../../../src/constants";
import { HistoryChart } from "../../../../src/components/HistoryChart";
import { Tabs } from "../../../../src/components/Tabs";
import { formatTime } from "../../../../src/components/time";
import { METRIC_LABEL, METRIC_NOUN, formatChange, formatCount, relativeChange, shortSha } from "../../../../src/format";
import type { Props } from "./benchmark.server";

export default function BenchmarkPage({ owner, repo, repository, name, arch, metric, points, limit }: Props) {
  const newestFirst = points.map((point, index) => ({ point, previous: points[index - 1] })).reverse();
  const url = (query: { arch: Arch; metric: Metric }) =>
    routeUrl("/repos/[owner]/[repo]/benchmark", { params: { owner, repo }, query: { name, ...query } });
  return (
    <>
      <p className="lede" style={{ marginBottom: 4 }}>
        <Link href={routeUrl("/repos/[owner]/[repo]", { params: { owner, repo } })}>{repository}</Link>
      </p>
      <h1>
        <span className="mono">{name}</span>
      </h1>
      <p className="lede">
        {arch} {METRIC_NOUN[metric]} on main, from the last {limit} pushes with results.
      </p>

      <Tabs
        label="Architecture"
        options={ARCHES}
        current={arch}
        href={(candidate) => url({ arch: candidate, metric })}
      />
      <Tabs
        label="Metric"
        options={METRICS}
        current={metric}
        href={(candidate) => url({ arch, metric: candidate })}
        text={(candidate) => METRIC_LABEL[candidate]}
      />

      {points.length === 0 ? (
        <div className="card">
          <p className="empty">
            No {arch} {METRIC_NOUN[metric]} for this benchmark from pushes to main yet.
          </p>
        </div>
      ) : (
        <>
          <HistoryChart points={points} label={`${name} ${METRIC_NOUN[metric]} on ${arch}, ${points.length} commits`} />
          <h2>Data</h2>
          <div className="card table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Commit</th>
                  <th className="num">Uploaded</th>
                  <th className="num">{METRIC_LABEL[metric]}</th>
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
                          query: metric === "instructions" ? { arch } : { arch, metric },
                        })}
                      >
                        {shortSha(point.sha)}
                      </Link>
                    </td>
                    <td className="num muted">{formatTime(point.createdAt)}</td>
                    <td className="num">{formatCount(point.value)}</td>
                    <td className="num muted">
                      {previous === undefined ? "" : formatChange(relativeChange(point.value, previous.value))}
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
