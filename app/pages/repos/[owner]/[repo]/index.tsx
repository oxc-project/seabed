import { Link } from "@void/react";
import { useState, type ComponentProps } from "react";
import { routeUrl } from "void/routes";
import { ARCHES, METRICS, type Arch, type Metric } from "../../../../src/constants";
import { SummaryChips } from "../../../../src/components/Summary";
import { TrendCard } from "../../../../src/components/TrendCard";
import { formatTime } from "../../../../src/components/time";
import { METRIC_LABEL, METRIC_NOUN, plural, shortSha } from "../../../../src/format";
import type { Trend, TrendCommit } from "../../../../src/trend";
import type { Props } from "./index.server";

export default function RepositoryPage(props: Props) {
  const { owner, repo, repository, pulls, mainRuns } = props;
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

      <Trends {...props} />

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

function Trends({ owner, repo, arch, metric, commits, trends }: Props) {
  const [filter, setFilter] = useState("");
  const needle = filter.trim().toLowerCase();
  const shown = needle === "" ? trends : trends.filter((trend) => trend.name.toLowerCase().includes(needle));
  const changed = shown
    .filter((trend) => trend.changes.length > 0)
    .sort((a, b) => Math.abs(b.rangeChange) - Math.abs(a.rangeChange) || (a.name < b.name ? -1 : 1));
  const unchanged = shown.filter((trend) => trend.changes.length === 0);
  const card = (trend: Trend) => (
    <TrendCard key={trend.name} trend={trend} commits={commits} owner={owner} repo={repo} arch={arch} metric={metric} />
  );

  return (
    <>
      <h2>Benchmarks on main</h2>
      <div className="trend-controls">
        <TrendTabs
          label="Architecture"
          options={ARCHES}
          current={arch}
          href={(candidate) => trendUrl(owner, repo, candidate, metric)}
        />
        <TrendTabs
          label="Metric"
          options={METRICS}
          current={metric}
          href={(candidate) => trendUrl(owner, repo, arch, candidate)}
          text={(candidate) => METRIC_LABEL[candidate]}
        />
        {trends.length > 0 && (
          <input
            className="trend-filter"
            type="search"
            placeholder="Filter benchmarks"
            aria-label="Filter benchmarks"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
        )}
      </div>
      {trends.length === 0 ? (
        <div className="card">
          <p className="empty">
            No {arch} {METRIC_NOUN[metric]} from pushes to main yet.
          </p>
        </div>
      ) : (
        <>
          <p className="lede">
            <TrendRange commits={commits} /> A marker shows each commit that changed a benchmark&apos;s count; select it
            to open that run.
          </p>
          {changed.length > 0 && <div className="trend-grid">{changed.map(card)}</div>}
          {unchanged.length > 0 && (
            <details className="trend-unchanged">
              <summary>{plural(unchanged.length, "benchmark")} unchanged</summary>
              <div className="trend-grid">{unchanged.map(card)}</div>
            </details>
          )}
          {shown.length === 0 && (
            <div className="card">
              <p className="empty">No benchmark names match &ldquo;{filter}&rdquo;.</p>
            </div>
          )}
        </>
      )}
    </>
  );
}

function TrendRange({ commits }: { commits: readonly TrendCommit[] }) {
  const from = formatTime(commits[0].createdAt).slice(0, 10);
  const to = formatTime(commits[commits.length - 1].createdAt).slice(0, 10);
  return (
    <>
      {plural(commits.length, "commit")} from {from} to {to}.
    </>
  );
}

function TrendTabs<T extends string>({
  label,
  options,
  current,
  href,
  text = (option) => option,
}: {
  label: string;
  options: readonly T[];
  current: T;
  href: (option: T) => ComponentProps<typeof Link>["href"];
  text?: (option: T) => string;
}) {
  return (
    <nav className="tabs" aria-label={label}>
      {options.map((option) => (
        <Link key={option} className="tab" aria-current={option === current ? "page" : undefined} href={href(option)}>
          {text(option)}
        </Link>
      ))}
    </nav>
  );
}

function trendUrl(owner: string, repo: string, arch: Arch, metric: Metric) {
  const query = { ...(arch === "amd64" ? {} : { arch }), ...(metric === "instructions" ? {} : { metric }) };
  return routeUrl("/repos/[owner]/[repo]", { params: { owner, repo }, query });
}
