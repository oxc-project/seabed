import type { Metric } from "./constants";
import { relativeChange } from "./format";

/**
 * Counts are deterministic for the same binary and input, so any change is real.
 * Changes within this fraction still show their exact delta but count as unchanged.
 */
export const THRESHOLD = 0.01;

/**
 * Estimated cycles include libc and depend on where data lands in the simulated cache, so they move
 * by a few percent when unrelated code shifts the heap or the executable. When a benchmark's
 * instructions are flat, a change in its cycles up to `CYCLES_NOISE` doesn't count. A larger one
 * still does: cache behaviour can get worse without executing anything more.
 */
export const CYCLES_NOISE = 0.05;
export const FLAT_INSTRUCTIONS = 0.001;

export type Status = "regressed" | "improved" | "unchanged" | "new" | "not-measured";

export const STATUS_ORDER: readonly Status[] = ["regressed", "improved", "new", "not-measured", "unchanged"];

export interface Baseline {
  value: number;
  sha: string;
  /**
   * Position in the run's ancestor list: 0 is the base commit itself. Null for an earlier run on the
   * default branch beyond those ancestors, the baseline for benchmarks measured only now and then,
   * such as sizes uploaded by each release.
   */
  depth: number | null;
}

export interface BaselineCandidate extends Baseline {
  benchmark: string;
}

export interface Row {
  benchmark: string;
  head: number | null;
  base: Baseline | null;
  /** (head - base) / base, when both exist. */
  change: number | null;
  status: Status;
  /** Set when the change is beyond the threshold but doesn't count; see `CYCLES_NOISE`. */
  noise?: true;
}

export interface Summary {
  regressed: number;
  improved: number;
  unchanged: number;
  new: number;
  notMeasured: number;
  /** How many of the unchanged ones moved beyond the threshold without counting. */
  noise?: number;
  /** Geometric mean of head/base minus one, over benchmarks measured in both. */
  geomeanChange: number | null;
  baselineFound: boolean;
}

export interface Comparison {
  rows: Row[];
  summary: Summary;
}

/** One metric's comparison for a run. A run compares each metric it measured separately. */
export interface MetricComparison {
  metric: Metric;
  comparison: Comparison;
}

/** Each measured metric's summary, as cached on the run. */
export type Summaries = Partial<Record<Metric, Summary>>;

export function summariesOf(comparisons: readonly MetricComparison[]): Summaries {
  return Object.fromEntries(comparisons.map(({ metric, comparison }) => [metric, comparison.summary]));
}

/** Runs cached before metrics existed hold one bare summary, which is for instructions. */
export function normalizeSummaries(stored: Summaries | Summary | null): Summaries {
  if (stored === null) return {};
  return "regressed" in stored ? { instructions: stored as Summary } : stored;
}

/** Keeps the nearest ancestor's measurement for each benchmark. */
export function pickBaselines(candidates: Iterable<BaselineCandidate>): Map<string, Baseline> {
  const baselines = new Map<string, Baseline>();
  for (const { benchmark, value, sha, depth } of candidates) {
    const current = baselines.get(benchmark);
    if (current === undefined || (depth ?? Infinity) < (current.depth ?? Infinity)) {
      baselines.set(benchmark, { value, sha, depth });
    }
  }
  return baselines;
}

export function classify(change: number): Status {
  if (change > THRESHOLD) return "regressed";
  if (change < -THRESHOLD) return "improved";
  return "unchanged";
}

/** Whether a benchmark was measured in both and its change counts. */
export function isChanged(row: Row | undefined): boolean {
  return row?.status === "regressed" || row?.status === "improved";
}

export function compare(head: ReadonlyMap<string, number>, baselines: ReadonlyMap<string, Baseline>): Comparison {
  const rows: Row[] = [];
  for (const [benchmark, value] of head) {
    const base = baselines.get(benchmark) ?? null;
    if (base === null) {
      rows.push({ benchmark, head: value, base: null, change: null, status: "new" });
      continue;
    }
    const change = relativeChange(value, base.value);
    rows.push({ benchmark, head: value, base, change, status: classify(change) });
  }
  for (const [benchmark, base] of baselines) {
    if (!head.has(benchmark)) {
      rows.push({ benchmark, head: null, base, change: null, status: "not-measured" });
    }
  }
  rows.sort(compareRows);
  return { rows, summary: summarize(rows, baselines.size > 0) };
}

/**
 * The cycles comparison, without the changes that `CYCLES_NOISE` rules out. Each metric finds its
 * own baseline, so flat instructions only say something about cycles compared with the same commit.
 */
export function discountCycles(cycles: Comparison, instructions: Comparison): Comparison {
  const flatSince = new Map(
    instructions.rows
      .filter((row) => row.change !== null && Math.abs(row.change) < FLAT_INSTRUCTIONS)
      .map((row) => [row.benchmark, row.base?.sha]),
  );
  const rows = cycles.rows.map((row): Row => {
    const flat = row.base !== null && flatSince.get(row.benchmark) === row.base.sha;
    if (!isChanged(row) || !flat || Math.abs(row.change ?? 0) > CYCLES_NOISE) return row;
    return { ...row, status: "unchanged", noise: true };
  });
  rows.sort(compareRows);
  return { rows, summary: summarize(rows, cycles.summary.baselineFound) };
}

function compareRows(a: Row, b: Row): number {
  const byStatus = STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status);
  if (byStatus !== 0) return byStatus;
  const magnitudeA = Math.abs(a.change ?? 0);
  const magnitudeB = Math.abs(b.change ?? 0);
  if (magnitudeA !== magnitudeB) return magnitudeB > magnitudeA ? 1 : -1;
  return a.benchmark < b.benchmark ? -1 : 1;
}

function summarize(rows: readonly Row[], baselineFound: boolean): Summary {
  const summary: Summary = {
    regressed: 0,
    improved: 0,
    unchanged: 0,
    new: 0,
    notMeasured: 0,
    geomeanChange: null,
    baselineFound,
  };
  const noise = rows.filter((row) => row.noise).length;
  if (noise > 0) summary.noise = noise;
  let logSum = 0;
  let compared = 0;
  for (const row of rows) {
    if (row.status === "not-measured") summary.notMeasured++;
    else summary[row.status]++;
    // A ratio needs both counts above zero; a change from or to zero still counts by its status.
    if (row.head !== null && row.base !== null && row.head > 0 && row.base.value > 0) {
      logSum += Math.log(row.head / row.base.value);
      compared++;
    }
  }
  if (compared > 0) summary.geomeanChange = Math.exp(logSum / compared) - 1;
  return summary;
}
