import type { Metric } from "./constants";

const countFormat = new Intl.NumberFormat("en-US");

/** Headings and column labels for each metric. */
export const METRIC_LABEL: Record<Metric, string> = {
  instructions: "Instructions",
  cycles: "Estimated cycles",
  size: "File size",
  peak: "Peak memory growth (bytes)",
  memory: "Peak memory (bytes)",
  allocations: "Allocations",
};

/** Each metric as a noun phrase, as in "amd64 instruction counts". */
export const METRIC_NOUN: Record<Metric, string> = {
  instructions: "instruction counts",
  cycles: "estimated cycles",
  size: "file sizes",
  peak: "peak memory growth",
  memory: "peak memory",
  allocations: "allocation counts",
};

/**
 * (value - base) / base. Counts are never negative, but some, such as allocations, can be zero: from
 * zero to zero is no change, and from zero to more is an unbounded regression.
 */
export function relativeChange(value: number, base: number): number {
  if (base === 0) return value === 0 ? 0 : Infinity;
  return (value - base) / base;
}

const listFormat = new Intl.ListFormat("en-US", { type: "conjunction" });

/** Joins phrases as in "a, b, and c". */
export function formatList(items: readonly string[]): string {
  return listFormat.format(items);
}

export function formatCount(value: number): string {
  return countFormat.format(value);
}

const compactFormat = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const BYTE_UNITS = ["B", "kB", "MB", "GB", "TB"];

/**
 * A value in a table cell: bytes for sizes and memory, in decimal units such as "204.0 MB", and
 * other counts compactly, such as "321.2K".
 */
export function formatValue(metric: Metric, value: number): string {
  if (metric === "size" || metric === "peak" || metric === "memory") {
    let unit = 0;
    let scaled = value;
    while (scaled >= 1000 && unit < BYTE_UNITS.length - 1) {
      scaled /= 1000;
      unit++;
    }
    return unit === 0 ? `${value} B` : `${scaled.toFixed(1)} ${BYTE_UNITS[unit]}`;
  }
  return compactFormat.format(value);
}

/** A change's values, as in "2 → 3", or exact when rounding would hide the difference. */
export function formatStep(metric: Metric, from: number, to: number): string {
  const [before, after] = [formatValue(metric, from), formatValue(metric, to)];
  return before === after ? `${formatCount(from)} → ${formatCount(to)}` : `${before} → ${after}`;
}

/** Formats a fractional change such as 0.0123 as "+1.23%". */
export function formatChange(change: number): string {
  if (change === Infinity) return "+∞";
  const percent = change * 100;
  const rounded = Math.abs(percent) < 0.005 ? 0 : percent;
  const sign = rounded > 0 ? "+" : rounded < 0 ? "-" : "±";
  return `${sign}${Math.abs(rounded).toFixed(2)}%`;
}

export function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

export function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}
