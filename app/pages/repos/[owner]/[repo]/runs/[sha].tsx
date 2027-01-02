import { Link } from "@void/react";
import { useMemo, useState } from "react";
import { routeUrl } from "void/routes";
import { STATUS_ORDER, isChanged, type Row, type Status } from "../../../../../src/compare";
import type { Arch, Metric } from "../../../../../src/constants";
import { StatusLabel } from "../../../../../src/components/Summary";
import { Tabs } from "../../../../../src/components/Tabs";
import { formatTime } from "../../../../../src/components/time";
import { METRIC_LABEL, METRIC_NOUN, formatChange, formatCount, plural, shortSha } from "../../../../../src/format";
import type { Props } from "./[sha].server";

type Filter = "changed" | Status | "all";
type Sort = "importance" | "change";

const FILTER_LABELS: Record<Filter, string> = {
  changed: "Changed",
  regressed: "Regressed",
  improved: "Improved",
  new: "New",
  "not-measured": "Not measured",
  unchanged: "Unchanged",
  all: "All",
};

export default function RunPage({
  owner,
  repo,
  repository,
  run,
  arches,
  metric,
  metrics,
  comparison,
  threshold,
  showAll,
}: Props) {
  const { rows, summary } = comparison;
  const counts = useMemo(() => countByStatus(rows), [rows]);
  // The page stays mounted between metrics, so a picked filter carries over. A `filter=all` link
  // keeps its own, so neither changes the other when going back and forward.
  const [picked, setPicked] = useState<Filter | null>(null);
  const [pickedOnLink, setPickedOnLink] = useState<Filter | null>(null);
  const initial = counts.regressed + counts.improved > 0 ? "changed" : "all";
  const filter = showAll ? (pickedOnLink ?? "all") : (picked ?? initial);
  const setFilter = showAll ? setPickedOnLink : setPicked;
  const [sort, setSort] = useState<Sort>("importance");

  const visible = useMemo(() => {
    const matching = rows.filter((row) => matches(row, filter));
    if (sort === "importance") return matching;
    return matching.sort((a, b) => (b.change ?? -Infinity) - (a.change ?? -Infinity));
  }, [rows, filter, sort]);

  const github = `https://github.com/${repository}`;
  const commit = (label: string, sha: string) => (
    <span>
      {label}{" "}
      <a className="mono" href={`${github}/commit/${sha}`}>
        {shortSha(sha)}
      </a>
    </span>
  );
  const url = (query: { arch: Arch; metric?: Metric }) => {
    // The open tabs link to this page as it is, so clicking one doesn't drop `filter=all`.
    const isHere = query.arch === run.arch && (query.metric ?? metric) === metric;
    return routeUrl("/repos/[owner]/[repo]/runs/[sha]", {
      params: { owner, repo, sha: run.sha },
      query: showAll && isHere ? { arch: run.arch, metric, filter: "all" } : query,
    });
  };
  const filters: Filter[] = ["changed", ...STATUS_ORDER.filter((status) => counts[status] > 0), "all"];

  return (
    <>
      <p className="lede" style={{ marginBottom: 4 }}>
        <Link href={routeUrl("/repos/[owner]/[repo]", { params: { owner, repo } })}>{repository}</Link>
      </p>
      <h1>
        {run.prNumber === null ? (
          <>
            Commit <span className="mono">{shortSha(run.sha)}</span>
          </>
        ) : (
          <>Pull request #{run.prNumber}</>
        )}
      </h1>
      <div className="meta">
        {run.prNumber !== null && <a href={`${github}/pull/${run.prNumber}`}>View pull request</a>}
        {run.headSha !== null && commit("Head", run.headSha)}
        {run.prNumber === null && commit("Commit", run.sha)}
        {run.baseSha !== null && commit("Base", run.baseSha)}
        <span>Updated {formatTime(run.updatedAt)}</span>
      </div>

      {arches.length > 1 && (
        <Tabs label="Architecture" options={arches} current={run.arch} href={(arch) => url({ arch })} />
      )}

      {metrics.length > 1 && (
        <Tabs
          label="Metric"
          options={metrics}
          current={metric}
          href={(candidate) => url({ arch: run.arch, metric: candidate })}
          text={(candidate) => METRIC_LABEL[candidate]}
        />
      )}

      <section className="card summary" aria-label="Summary">
        {!summary.baselineFound ? (
          <span className="muted">
            No baseline yet. Seabed has no {run.arch} results for the base commit or its recent ancestors.
          </span>
        ) : (
          <>
            <Figure value={summary.regressed} label="regressed" />
            <Figure value={summary.improved} label="improved" />
            <Figure value={summary.unchanged} label="unchanged" />
            {summary.new > 0 && <Figure value={summary.new} label="new" />}
            {summary.notMeasured > 0 && <Figure value={summary.notMeasured} label="not measured" />}
            {summary.geomeanChange !== null && (
              <div className="summary-figure">
                <strong>{formatChange(summary.geomeanChange)}</strong>
                <span>geometric mean</span>
              </div>
            )}
          </>
        )}
      </section>
      <p className="muted" style={{ fontSize: 13, margin: "-8px 0 16px" }}>
        {run.arch} {METRIC_NOUN[metric]}. Changes beyond {threshold * 100}% count as regressions or improvements.
        {(summary.noise ?? 0) > 0 &&
          ` ${plural(summary.noise ?? 0, "benchmark")} moved further without executing different instructions. That's usually memory layout, so it counts as unchanged.`}
      </p>

      <div className="tabs" role="group" aria-label="Filter benchmarks">
        {filters.map((key) => (
          <button key={key} type="button" className="tab" aria-pressed={filter === key} onClick={() => setFilter(key)}>
            {FILTER_LABELS[key]}{" "}
            {key === "all" ? rows.length : key === "changed" ? counts.regressed + counts.improved : counts[key]}
          </button>
        ))}
      </div>

      <div className="card">
        {visible.length === 0 ? (
          <p className="empty">No benchmarks match this filter.</p>
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Benchmark</th>
                  <th>Status</th>
                  <th className="num">Baseline</th>
                  <th className="num">Measured</th>
                  <th className="num" aria-sort={sort === "change" ? "descending" : "none"}>
                    <button
                      type="button"
                      className="sort"
                      onClick={() => setSort(sort === "change" ? "importance" : "change")}
                    >
                      Change {sort === "change" ? "↓" : "↕"}
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody>
                {visible.map((row) => (
                  <tr key={row.benchmark}>
                    <td className="benchmark">
                      <Link
                        href={routeUrl("/repos/[owner]/[repo]/benchmark", {
                          params: { owner, repo },
                          query:
                            metric === "instructions"
                              ? { name: row.benchmark, arch: run.arch }
                              : { name: row.benchmark, arch: run.arch, metric },
                        })}
                      >
                        {row.benchmark}
                      </Link>
                    </td>
                    <td>
                      <StatusLabel status={row.status} />
                      {row.noise && <span className="muted"> (noise)</span>}
                    </td>
                    <td className="num">
                      {row.base === null ? "" : formatCount(row.base.value)}
                      {row.base !== null && row.base.sha !== run.baseSha && (
                        <div className="muted" style={{ fontSize: 12 }}>
                          at <span className="mono">{shortSha(row.base.sha)}</span>
                        </div>
                      )}
                    </td>
                    <td className="num">{row.head === null ? "" : formatCount(row.head)}</td>
                    <td className={`num ${changeClass(row)}`}>{row.change === null ? "" : formatChange(row.change)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <p className="muted" style={{ fontSize: 13 }}>
        {plural(rows.length, "benchmark")} in total.
      </p>
    </>
  );
}

function Figure({ value, label }: { value: number; label: string }) {
  return (
    <div className="summary-figure">
      <strong>{value}</strong>
      <span>{label}</span>
    </div>
  );
}

function countByStatus(rows: readonly Row[]): Record<Status, number> {
  const counts: Record<Status, number> = { regressed: 0, improved: 0, unchanged: 0, new: 0, "not-measured": 0 };
  for (const row of rows) counts[row.status]++;
  return counts;
}

function matches(row: Row, filter: Filter): boolean {
  if (filter === "all") return true;
  if (filter === "changed") return isChanged(row);
  return row.status === filter;
}

function changeClass(row: Row): string {
  if (row.status === "regressed") return "delta-bad";
  if (row.status === "improved") return "delta-good";
  return "muted";
}
