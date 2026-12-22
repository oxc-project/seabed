import { relativeChange } from "./format";

/** One push to main, oldest first in a trend. */
export interface TrendCommit {
  sha: string;
  createdAt: number;
}

/** A commit where a benchmark's count differs from its previous measurement. */
export interface TrendChange {
  index: number;
  from: number;
  to: number;
}

/**
 * One benchmark's history over the commits of a trend. Counts stay flat between changes, so each
 * stretch of consecutive measurements keeps only its ends and the points on either side of each
 * change; straight lines between the kept points redraw the full series.
 */
export interface Trend {
  name: string;
  /** Runs of consecutive measured commits, as `[commitIndex, value]` points. */
  stretches: [number, number][][];
  changes: TrendChange[];
  first: number;
  last: number;
  /** `last / first - 1` over the commits shown; see `relativeChange` for counts of zero. */
  rangeChange: number;
}

export interface TrendRow {
  runId: number;
  benchmark: string;
  value: number;
}

/** Builds each benchmark's trend from runs given oldest first and their measurements. */
export function buildTrends(runs: readonly { id: number }[], rows: readonly TrendRow[]): Trend[] {
  const position = new Map(runs.map((run, index) => [run.id, index]));
  const series = new Map<string, (number | undefined)[]>();
  for (const row of rows) {
    const index = position.get(row.runId);
    if (index === undefined) continue;
    let values = series.get(row.benchmark);
    if (values === undefined) series.set(row.benchmark, (values = Array.from({ length: runs.length })));
    values[index] = row.value;
  }
  return [...series].map(([name, values]) => trendOf(name, values)).sort((a, b) => (a.name < b.name ? -1 : 1));
}

function trendOf(name: string, values: readonly (number | undefined)[]): Trend {
  const stretches: [number, number][][] = [];
  const changes: TrendChange[] = [];
  let previous: number | undefined;
  let stretch: [number, number][] | null = null;
  let first: number | undefined;
  for (let index = 0; index < values.length; index++) {
    const value = values[index];
    if (value === undefined) {
      stretch = null;
      continue;
    }
    first ??= value;
    if (previous !== undefined && value !== previous) changes.push({ index, from: previous, to: value });
    if (stretch === null) stretches.push((stretch = []));
    // Keep each stretch's ends and both sides of every change; anything between them repeats.
    if (values[index - 1] !== value || values[index + 1] !== value) stretch.push([index, value]);
    previous = value;
  }
  const last = previous!;
  return { name, stretches, changes, first: first!, last, rangeChange: relativeChange(last, first!) };
}

/** Every measured commit's value, redrawn from a trend's kept points. */
export function expandTrend(trend: Pick<Trend, "stretches">): Map<number, number> {
  const values = new Map<number, number>();
  for (const stretch of trend.stretches) {
    for (let point = 0; point < stretch.length; point++) {
      const [index, value] = stretch[point];
      const end = point + 1 < stretch.length ? stretch[point + 1][0] : index + 1;
      for (let at = index; at < end; at++) values.set(at, value);
    }
  }
  return values;
}
