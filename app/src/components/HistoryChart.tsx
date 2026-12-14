import { useRef, useState, type PointerEvent } from "react";
import { formatChange, formatCount, shortSha } from "../format";
import { formatTime } from "./time";

export interface HistoryPoint {
  sha: string;
  createdAt: number;
  instructions: number;
}

const WIDTH = 960;
const HEIGHT = 280;
const PAD = { top: 16, right: 84, bottom: 30, left: 64 };
const PLOT_W = WIDTH - PAD.left - PAD.right;
const PLOT_H = HEIGHT - PAD.top - PAD.bottom;

/** One series of instruction counts over main-branch commits, oldest first. */
export function HistoryChart({ points, label }: { points: readonly HistoryPoint[]; label: string }) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [active, setActive] = useState<number | null>(null);

  const values = points.map((point) => point.instructions);
  const { min, max, ticks, step } = niceScale(Math.min(...values), Math.max(...values));
  const x = (index: number) => PAD.left + (points.length === 1 ? PLOT_W / 2 : (index / (points.length - 1)) * PLOT_W);
  const y = (value: number) => PAD.top + PLOT_H - ((value - min) / (max - min)) * PLOT_H;
  const path = points.map((point, index) => `${index === 0 ? "M" : "L"}${x(index)},${y(point.instructions)}`).join("");
  const last = points.length - 1;

  function onPointerMove(event: PointerEvent<SVGRectElement>) {
    const svg = svgRef.current;
    if (svg === null) return;
    const box = svg.getBoundingClientRect();
    const plotX = ((event.clientX - box.left) / box.width) * WIDTH - PAD.left;
    const index = points.length === 1 ? 0 : Math.round((plotX / PLOT_W) * (points.length - 1));
    setActive(Math.min(last, Math.max(0, index)));
  }

  const point = active === null ? null : points[active];
  const previous = active === null || active === 0 ? null : points[active - 1];

  return (
    <div className="card chart">
      <svg ref={svgRef} viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={label}>
        {ticks.map((tick) => (
          <g key={tick}>
            <line className="grid" x1={PAD.left} x2={PAD.left + PLOT_W} y1={y(tick)} y2={y(tick)} />
            <text x={PAD.left - 8} y={y(tick)} textAnchor="end" dominantBaseline="middle">
              {formatTick(tick, step)}
            </text>
          </g>
        ))}
        <line className="baseline" x1={PAD.left} x2={PAD.left + PLOT_W} y1={PAD.top + PLOT_H} y2={PAD.top + PLOT_H} />
        <text x={PAD.left} y={HEIGHT - 8} textAnchor="start">
          {formatTime(points[0].createdAt).slice(0, 10)}
        </text>
        {last > 0 && (
          <text x={PAD.left + PLOT_W} y={HEIGHT - 8} textAnchor="end">
            {formatTime(points[last].createdAt).slice(0, 10)}
          </text>
        )}

        {point !== null && active !== null && (
          <line className="crosshair" x1={x(active)} x2={x(active)} y1={PAD.top} y2={PAD.top + PLOT_H} />
        )}
        {last > 0 && <path className="series" d={path} />}
        <circle className="dot" cx={x(last)} cy={y(points[last].instructions)} r={4} />
        <text className="end-label" x={x(last) + 10} y={y(points[last].instructions)} dominantBaseline="middle">
          {formatTick(points[last].instructions, step / 10)}
        </text>
        {point !== null && active !== null && active !== last && (
          <circle className="dot" cx={x(active)} cy={y(point.instructions)} r={4} />
        )}

        <rect
          x={PAD.left - 12}
          y={PAD.top}
          width={PLOT_W + 24}
          height={PLOT_H}
          fill="transparent"
          onPointerMove={onPointerMove}
          onPointerDown={onPointerMove}
          onPointerLeave={() => setActive(null)}
        />
      </svg>
      {point !== null && active !== null && (
        <div
          className="tooltip"
          style={
            x(active) > WIDTH / 2
              ? { right: `${((WIDTH - x(active)) / WIDTH) * 100 + 1}%` }
              : { left: `${(x(active) / WIDTH) * 100 + 1}%` }
          }
        >
          <strong>{formatCount(point.instructions)}</strong>
          <span>
            <span className="mono">{shortSha(point.sha)}</span> · {formatTime(point.createdAt)}
          </span>
          {previous !== null && (
            <span style={{ display: "block" }}>
              {formatChange((point.instructions - previous.instructions) / previous.instructions)} vs previous
            </span>
          )}
        </div>
      )}
    </div>
  );
}

/** Rounds the domain out to 4–6 evenly spaced ticks. */
export function niceScale(low: number, high: number): { min: number; max: number; step: number; ticks: number[] } {
  if (low === high) {
    const pad = Math.max(1, Math.abs(low) * 0.01);
    low -= pad;
    high += pad;
  }
  const rough = (high - low) / 4;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((factor) => factor * magnitude).find((candidate) => candidate >= rough)!;
  const min = Math.floor(low / step) * step;
  const max = Math.ceil(high / step) * step;
  const ticks: number[] = [];
  for (let tick = min; tick <= max + step / 2; tick += step) ticks.push(Number(tick.toPrecision(12)));
  return { min, max, step, ticks };
}

/** Compacts large counts while keeping enough decimals to tell neighboring ticks apart. */
export function formatTick(value: number, step: number): string {
  const units = [
    { size: 1e9, suffix: "B" },
    { size: 1e6, suffix: "M" },
    { size: 1e3, suffix: "K" },
  ];
  const unit = units.find((candidate) => Math.abs(value) >= candidate.size);
  if (unit === undefined) return formatCount(Math.round(value));
  const decimals = Math.min(6, Math.max(0, Math.ceil(-Math.log10(step / unit.size))));
  return `${(value / unit.size).toFixed(decimals)}${unit.suffix}`;
}
