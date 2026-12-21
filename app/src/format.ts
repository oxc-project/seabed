import type { Metric } from "./constants";

const countFormat = new Intl.NumberFormat("en-US");

/** Headings and column labels for each metric. */
export const METRIC_LABEL: Record<Metric, string> = {
  instructions: "Instructions",
  cycles: "Estimated cycles",
  size: "Binary size",
};

/** Each metric as a noun phrase, as in "amd64 instruction counts". */
export const METRIC_NOUN: Record<Metric, string> = {
  instructions: "instruction counts",
  cycles: "estimated cycles",
  size: "binary sizes",
};

const listFormat = new Intl.ListFormat("en-US", { type: "conjunction" });

/** Joins phrases as in "a, b, and c". */
export function formatList(items: readonly string[]): string {
  return listFormat.format(items);
}

export function formatCount(value: number): string {
  return countFormat.format(value);
}

/** Formats a fractional change such as 0.0123 as "+1.23%". */
export function formatChange(change: number): string {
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
