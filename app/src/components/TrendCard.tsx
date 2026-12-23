import { Link } from "@void/react";
import { useState } from "react";
import { routeUrl } from "void/routes";
import type { Arch, Metric } from "../constants";
import { formatChange, formatCount, plural, relativeChange, shortSha } from "../format";
import type { Trend, TrendCommit } from "../trend";
import { formatTick, niceScale } from "./HistoryChart";
import { formatTime } from "./time";

const WIDTH = 480;
const HEIGHT = 120;
const PAD = { top: 10, right: 10, bottom: 10, left: 76 };
const PLOT_W = WIDTH - PAD.left - PAD.right;
const PLOT_H = HEIGHT - PAD.top - PAD.bottom;
const MARKER = 5;

interface Props {
  trend: Trend;
  /** Every card shares these commits, so the same commit lines up across cards. */
  commits: readonly TrendCommit[];
  owner: string;
  repo: string;
  arch: Arch;
  metric: Metric;
}

/** One benchmark's line over main, with a marker on each commit that changed its count. */
export function TrendCard({ trend, commits, owner, repo, arch, metric }: Props) {
  const [active, setActive] = useState<number | null>(null);
  const points = trend.stretches.flat();
  const values = points.map(([, value]) => value);
  const { min, max, ticks, step } = niceScale(Math.min(...values), Math.max(...values));
  const span = Math.max(1, commits.length - 1);
  const x = (index: number) => PAD.left + (commits.length === 1 ? PLOT_W / 2 : (index / span) * PLOT_W);
  const y = (value: number) => PAD.top + PLOT_H - ((value - min) / (max - min)) * PLOT_H;
  const path = trend.stretches
    .map((stretch) => stretch.map(([index, value], at) => `${at === 0 ? "M" : "L"}${x(index)},${y(value)}`).join(""))
    .join("");
  const query = metric === "instructions" ? { arch } : { arch, metric };
  const change = active === null ? null : trend.changes[active];
  const label = `${trend.name}: ${plural(trend.changes.length, "change")} over ${plural(commits.length, "commit")}, ${formatDelta(trend.first, trend.last)}`;

  return (
    <div className="card trend-card">
      <div className="trend-head">
        <Link
          className="mono trend-name"
          href={routeUrl("/repos/[owner]/[repo]/benchmark", {
            params: { owner, repo },
            query: { name: trend.name, ...query },
          })}
        >
          {trend.name}
        </Link>
        <span className="trend-value">
          {formatCount(trend.last)}
          {trend.changes.length > 0 && (
            <span className={trend.rangeChange > 0 ? "delta-bad" : trend.rangeChange < 0 ? "delta-good" : "muted"}>
              {formatDelta(trend.first, trend.last)}
            </span>
          )}
        </span>
      </div>
      <div className="chart trend-chart">
        <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={label}>
          {ticks.map((tick, index) => (
            <g key={tick}>
              <line className="grid" x1={PAD.left} x2={PAD.left + PLOT_W} y1={y(tick)} y2={y(tick)} />
              {(index === 0 || index === ticks.length - 1) && (
                <text x={PAD.left - 8} y={y(tick)} textAnchor="end" dominantBaseline="middle">
                  {formatTick(tick, step)}
                </text>
              )}
            </g>
          ))}
          <path className="series" d={path} />
          {points.length === 1 && <circle className="dot" cx={x(points[0][0])} cy={y(points[0][1])} r={3} />}
          {trend.changes.map((item, index) => {
            const cx = x(item.index);
            const cy = y(item.to);
            const up = item.to > item.from;
            const commit = commits[item.index];
            return (
              <a
                key={item.index}
                href={routeUrl("/repos/[owner]/[repo]/runs/[sha]", {
                  params: { owner, repo, sha: commit.sha },
                  query,
                })}
                aria-label={`${shortSha(commit.sha)}: ${formatDelta(item.from, item.to)}`}
                onPointerEnter={() => setActive(index)}
                onPointerLeave={() => setActive(null)}
                onFocus={() => setActive(index)}
                onBlur={() => setActive(null)}
              >
                <circle cx={cx} cy={cy} r={10} fill="transparent" />
                <path
                  className={up ? "marker marker-up" : "marker marker-down"}
                  d={
                    up
                      ? `M${cx},${cy - MARKER}L${cx + MARKER},${cy + MARKER * 0.8}L${cx - MARKER},${cy + MARKER * 0.8}Z`
                      : `M${cx},${cy + MARKER}L${cx + MARKER},${cy - MARKER * 0.8}L${cx - MARKER},${cy - MARKER * 0.8}Z`
                  }
                />
              </a>
            );
          })}
        </svg>
        {change !== null && change !== undefined && (
          <div
            className="tooltip"
            style={
              x(change.index) > WIDTH / 2
                ? { right: `${((WIDTH - x(change.index)) / WIDTH) * 100 + 2}%` }
                : { left: `${(x(change.index) / WIDTH) * 100 + 2}%` }
            }
          >
            <strong className={change.to > change.from ? "delta-bad" : "delta-good"}>
              {formatDelta(change.from, change.to)}
            </strong>
            <span>
              {formatCount(change.from)} → {formatCount(change.to)}{" "}
              <span className="muted">({signedCount(change.to - change.from)})</span>
            </span>
            <span style={{ display: "block" }}>
              <span className="mono">{shortSha(commits[change.index].sha)}</span> ·{" "}
              {formatTime(commits[change.index].createdAt)}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

/** A percentage, or the exact count difference when the change rounds to zero percent. */
function formatDelta(from: number, to: number): string {
  const change = relativeChange(to, from);
  return Math.abs(change) < 0.00005 && to !== from ? signedCount(to - from) : formatChange(change);
}

function signedCount(difference: number): string {
  return `${difference > 0 ? "+" : difference < 0 ? "-" : "±"}${formatCount(Math.abs(difference))}`;
}
