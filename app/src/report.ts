import type { Arch } from "./constants";
import { THRESHOLD, type Comparison, type Row, type Summary } from "./compare";
import { formatChange, formatCount, plural, shortSha } from "./format";

export const COMMENT_MARKER = "<!-- seabed-report -->";

/** GitHub rejects comment bodies over 65,536 characters. */
const MAX_COMMENT_LENGTH = 60_000;
const MAX_CHANGED_ROWS = 100;
const MAX_DETAIL_ROWS = 50;

export interface RunContext {
  repository: string;
  arch: Arch;
  /** The measured commit. For pull requests, this is GitHub's merge commit. */
  sha: string;
  headSha: string | null;
  baseSha: string | null;
  prNumber: number | null;
  url: string;
}

export interface ArchReport {
  run: RunContext;
  comparison: Comparison;
}

export function headline(reports: readonly ArchReport[], prNumber: number | null): string {
  if (!reports.some((report) => report.comparison.summary.baselineFound)) {
    return "No baseline yet: Seabed has no results for the base commit or its recent ancestors.";
  }
  const regressed = distinctBenchmarks(reports, "regressed");
  const improved = distinctBenchmarks(reports, "improved");
  const threshold = formatThreshold();
  if (prNumber !== null) {
    const subject = `Merging #${prNumber} will`;
    if (regressed > 0 && improved > 0) {
      return `${subject} regress ${plural(regressed, "benchmark")} and improve ${improved}.`;
    }
    if (regressed > 0) return `${subject} regress ${plural(regressed, "benchmark")}.`;
    if (improved > 0) return `${subject} improve ${plural(improved, "benchmark")}.`;
    return `${subject} not change any benchmark by more than ${threshold}.`;
  }
  if (regressed > 0 && improved > 0) {
    return `Regressed ${plural(regressed, "benchmark")} and improved ${improved}.`;
  }
  if (regressed > 0) return `Regressed ${plural(regressed, "benchmark")}.`;
  if (improved > 0) return `Improved ${plural(improved, "benchmark")}.`;
  return `No benchmark changed by more than ${threshold}.`;
}

/** The report for a single upload, used in the API response and the job summary. */
export function renderRunReport(report: ArchReport): string {
  return [
    `## Seabed instruction counts (${report.run.arch})`,
    "",
    `**${headline([report], report.run.prNumber)}**`,
    "",
    renderSection(report, { heading: false, compact: false }),
  ].join("\n");
}

/** One sticky comment per pull request, with a section for each architecture. */
export function renderPullComment(prNumber: number, reports: readonly ArchReport[]): string {
  const full = pullComment(prNumber, reports, false);
  return full.length <= MAX_COMMENT_LENGTH ? full : pullComment(prNumber, reports, true);
}

function pullComment(prNumber: number, reports: readonly ArchReport[], compact: boolean): string {
  return [
    COMMENT_MARKER,
    "## Seabed instruction counts",
    "",
    `**${headline(reports, prNumber)}**`,
    "",
    ...reports.map((report) => renderSection(report, { heading: true, compact })),
  ].join("\n");
}

export interface CommitStatus {
  state: "success" | "failure";
  description: string;
}

export function commitStatus(summary: Summary): CommitStatus {
  if (!summary.baselineFound) return { state: "success", description: "No baseline yet" };
  const parts: string[] = [];
  if (summary.regressed > 0) parts.push(`${summary.regressed} regressed`);
  if (summary.improved > 0) parts.push(`${summary.improved} improved`);
  if (parts.length === 0) parts.push(`No changes over ${formatThreshold()}`);
  if (summary.geomeanChange !== null) parts.push(`geomean ${formatChange(summary.geomeanChange)}`);
  return {
    state: summary.regressed > 0 ? "failure" : "success",
    description: parts.join(", "),
  };
}

function renderSection(report: ArchReport, options: { heading: boolean; compact: boolean }): string {
  const { run, comparison } = report;
  const lines: string[] = [];
  if (options.heading) lines.push(`### ${run.arch}`, "");
  lines.push(...describeCommits(report), "");

  const changed = comparison.rows.filter((row) => row.status === "regressed" || row.status === "improved");
  if (changed.length > 0) {
    lines.push(...table(changed, MAX_CHANGED_ROWS, run.url), "");
  }
  if (!options.compact) {
    lines.push(...details(comparison.rows, "new", "new", run.url));
    lines.push(...details(comparison.rows, "not-measured", "not measured in this run", run.url));
    lines.push(...details(comparison.rows, "unchanged", "unchanged", run.url));
  }
  lines.push(`[View the full report](${run.url})`, "");
  return lines.join("\n");
}

function describeCommits({ run, comparison }: ArchReport): string[] {
  const github = `https://github.com/${run.repository}/commit`;
  const link = (sha: string) => `[\`${shortSha(sha)}\`](${github}/${sha})`;
  const lines: string[] = [];
  if (run.prNumber !== null && run.headSha !== null && run.baseSha !== null) {
    lines.push(`Measured ${link(run.headSha)} merged into ${link(run.baseSha)}.`);
  } else {
    lines.push(`Measured ${link(run.sha)}.`);
  }

  const baselines = baselineCommits(comparison.rows);
  if (baselines.length === 0) {
    lines.push("No baseline found.");
  } else {
    const [nearest, ...others] = baselines;
    let text = `Baseline: ${link(nearest.sha)}`;
    if (nearest.depth > 0) text += ` (${plural(nearest.depth, "commit")} before the base)`;
    if (others.length > 0) text += ` and ${plural(others.length, "older commit")} for some benchmarks`;
    lines.push(`${text}.`);
  }

  const { geomeanChange } = comparison.summary;
  if (geomeanChange !== null) {
    const compared = comparison.rows.filter((row) => row.head !== null && row.base !== null).length;
    lines.push(`Geometric mean: ${formatChange(geomeanChange)} across ${plural(compared, "benchmark")}.`);
  }
  // Separate lines render as one paragraph unless they end with a hard break.
  return lines.map((line, index) => (index < lines.length - 1 ? `${line}<br>` : line));
}

function baselineCommits(rows: readonly Row[]): { sha: string; depth: number }[] {
  const bySha = new Map<string, number>();
  for (const row of rows) {
    if (row.base !== null) bySha.set(row.base.sha, row.base.depth);
  }
  return [...bySha].map(([sha, depth]) => ({ sha, depth })).sort((a, b) => a.depth - b.depth);
}

function details(rows: readonly Row[], status: Row["status"], label: string, url: string): string[] {
  const matching = rows.filter((row) => row.status === status);
  if (matching.length === 0) return [];
  return [
    `<details><summary>${matching.length} ${label}</summary>`,
    "",
    ...table(matching, MAX_DETAIL_ROWS, url),
    "",
    "</details>",
    "",
  ];
}

function table(rows: readonly Row[], limit: number, url: string): string[] {
  const lines = ["| Benchmark | Baseline | Measured | Change |", "| --- | ---: | ---: | ---: |"];
  for (const row of rows.slice(0, limit)) {
    const base = row.base === null ? "" : formatCount(row.base.instructions);
    const head = row.head === null ? "" : formatCount(row.head);
    lines.push(`| ${code(row.benchmark)} | ${base} | ${head} | ${changeCell(row)} |`);
  }
  if (rows.length > limit) {
    lines.push("", `${rows.length - limit} more in the [full report](${url}).`);
  }
  return lines;
}

function changeCell(row: Row): string {
  if (row.change === null) return "";
  const text = formatChange(row.change);
  return row.status === "regressed" || row.status === "improved" ? `**${text}**` : text;
}

function code(name: string): string {
  const escaped = name.replaceAll("|", "\\|");
  return name.includes("`") ? `\`\` ${escaped} \`\`` : `\`${escaped}\``;
}

function distinctBenchmarks(reports: readonly ArchReport[], status: Row["status"]): number {
  const names = new Set<string>();
  for (const report of reports) {
    for (const row of report.comparison.rows) {
      if (row.status === status) names.add(row.benchmark);
    }
  }
  return names.size;
}

function formatThreshold(): string {
  return `${THRESHOLD * 100}%`;
}
