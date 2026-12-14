/**
 * Instruction counts are deterministic for the same binary and input, so any change is real.
 * Changes within this fraction still show their exact delta but count as unchanged.
 */
export const THRESHOLD = 0.01;

export type Status = "regressed" | "improved" | "unchanged" | "new" | "not-measured";

export const STATUS_ORDER: readonly Status[] = ["regressed", "improved", "new", "not-measured", "unchanged"];

export interface Baseline {
  instructions: number;
  sha: string;
  /** Position in the run's ancestor list: 0 is the base commit itself. */
  depth: number;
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
}

export interface Summary {
  regressed: number;
  improved: number;
  unchanged: number;
  new: number;
  notMeasured: number;
  /** Geometric mean of head/base minus one, over benchmarks measured in both. */
  geomeanChange: number | null;
  baselineFound: boolean;
}

export interface Comparison {
  rows: Row[];
  summary: Summary;
}

/** Keeps the nearest ancestor's measurement for each benchmark. */
export function pickBaselines(candidates: Iterable<BaselineCandidate>): Map<string, Baseline> {
  const baselines = new Map<string, Baseline>();
  for (const { benchmark, instructions, sha, depth } of candidates) {
    const current = baselines.get(benchmark);
    if (current === undefined || depth < current.depth) {
      baselines.set(benchmark, { instructions, sha, depth });
    }
  }
  return baselines;
}

export function classify(change: number, threshold = THRESHOLD): Status {
  if (change > threshold) return "regressed";
  if (change < -threshold) return "improved";
  return "unchanged";
}

export function compare(
  head: ReadonlyMap<string, number>,
  baselines: ReadonlyMap<string, Baseline>,
  threshold = THRESHOLD,
): Comparison {
  const rows: Row[] = [];
  for (const [benchmark, instructions] of head) {
    const base = baselines.get(benchmark) ?? null;
    if (base === null) {
      rows.push({ benchmark, head: instructions, base: null, change: null, status: "new" });
      continue;
    }
    const change = (instructions - base.instructions) / base.instructions;
    rows.push({ benchmark, head: instructions, base, change, status: classify(change, threshold) });
  }
  for (const [benchmark, base] of baselines) {
    if (!head.has(benchmark)) {
      rows.push({ benchmark, head: null, base, change: null, status: "not-measured" });
    }
  }
  rows.sort(compareRows);
  return { rows, summary: summarize(rows, baselines.size > 0) };
}

function compareRows(a: Row, b: Row): number {
  const byStatus = STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status);
  if (byStatus !== 0) return byStatus;
  const byMagnitude = Math.abs(b.change ?? 0) - Math.abs(a.change ?? 0);
  if (byMagnitude !== 0) return byMagnitude;
  return a.benchmark < b.benchmark ? -1 : a.benchmark > b.benchmark ? 1 : 0;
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
  let logSum = 0;
  let compared = 0;
  for (const row of rows) {
    if (row.status === "not-measured") summary.notMeasured++;
    else summary[row.status]++;
    if (row.head !== null && row.base !== null) {
      logSum += Math.log(row.head / row.base.instructions);
      compared++;
    }
  }
  if (compared > 0) summary.geomeanChange = Math.exp(logSum / compared) - 1;
  return summary;
}
