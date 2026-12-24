import { METRICS, type Arch, type Metric } from "./constants";
import { THRESHOLD, type Comparison, type MetricComparison, type Row, type Summary } from "./compare";
import {
  METRIC_LABEL,
  METRIC_NOUN,
  formatChange,
  formatCount,
  formatList,
  formatValue,
  plural,
  shortSha,
} from "./format";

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
  /** False for runs from a fork. Defaults to true. */
  trusted?: boolean;
  url: string;
}

export interface ArchReport {
  run: RunContext;
  /** One comparison per metric the run measured, in `METRICS` order. */
  comparisons: readonly MetricComparison[];
}

/** The metrics any of the reports measured, in `METRICS` order. */
function measuredMetrics(reports: readonly ArchReport[]): Metric[] {
  return METRICS.filter((metric) =>
    reports.some((report) => report.comparisons.some((entry) => entry.metric === metric)),
  );
}

/** Names what the report covers, such as "Seabed instruction counts". */
function title(reports: readonly ArchReport[]): string {
  const measured = measuredMetrics(reports);
  return `Seabed ${formatList((measured.length > 0 ? measured : METRICS.slice(0, 1)).map((metric) => METRIC_NOUN[metric]))}`;
}

export function headline(reports: readonly ArchReport[], prNumber: number | null): string {
  if (!reports.some((report) => report.comparisons.some((entry) => entry.comparison.summary.baselineFound))) {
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

export const FORK_NOTE =
  "> Measured by a workflow run from a fork. Seabed read these counts from GitHub, but the pull request's code produced them, so they never become a baseline.";

/** The note for reports that include a fork's run, as lines to insert. */
function forkNote(reports: readonly ArchReport[]): string[] {
  return reports.some((report) => report.run.trusted === false) ? [FORK_NOTE, ""] : [];
}

/** The report for a single upload, used in the API response and the job summary. */
export function renderRunReport(report: ArchReport): string {
  return [
    // Most runs are amd64, so only another architecture is worth naming.
    `## ${title([report])}${report.run.arch === "amd64" ? "" : ` (${report.run.arch})`}`,
    "",
    `**${headline([report], report.run.prNumber)}**`,
    "",
    ...forkNote([report]),
    renderBody([report], false),
  ].join("\n");
}

/** One sticky comment per pull request, with every architecture and metric in one table. */
export function renderPullComment(prNumber: number, reports: readonly ArchReport[]): string {
  const full = pullComment(prNumber, reports, false);
  return full.length <= MAX_COMMENT_LENGTH ? full : pullComment(prNumber, reports, true);
}

function pullComment(prNumber: number, reports: readonly ArchReport[], compact: boolean): string {
  return [
    COMMENT_MARKER,
    `## ${title(reports)}`,
    "",
    `**${headline(reports, prNumber)}**`,
    "",
    ...forkNote(reports),
    renderBody(reports, compact),
  ].join("\n");
}

export interface CommitStatus {
  state: "success" | "failure";
  description: string;
}

/** GitHub cuts a commit status's description off after this many characters. */
export const MAX_STATUS_DESCRIPTION = 140;

/** One status for all of a run's metrics. It fails when any metric regressed. */
export function commitStatus(entries: readonly { metric: Metric; summary: Summary }[]): CommitStatus {
  if (entries.length === 1) return summaryStatus(entries[0].summary);
  const statuses = entries.map(({ metric, summary }) => ({ metric, summary, status: summaryStatus(summary) }));
  const state = statuses.some(({ status }) => status.state === "failure") ? "failure" : "success";
  const description = statuses.map(({ metric, status }) => `${metric}: ${status.description}`).join("; ");
  if (description.length <= MAX_STATUS_DESCRIPTION) return { state, description };
  // Too long for every metric's geomean: name only the metrics that changed, by their counts.
  const changed = statuses.flatMap(({ metric, summary }) => {
    const counts = changeCounts(summary);
    return counts.length > 0 ? [`${metric}: ${counts.join(", ")}`] : [];
  });
  return { state, description: changed.length > 0 ? changed.join("; ") : `No changes over ${formatThreshold()}` };
}

function summaryStatus(summary: Summary): CommitStatus {
  if (!summary.baselineFound) return { state: "success", description: "No baseline yet" };
  const parts = changeCounts(summary);
  if (parts.length === 0) parts.push(`No changes over ${formatThreshold()}`);
  if (summary.geomeanChange !== null) parts.push(`geomean ${formatChange(summary.geomeanChange)}`);
  return {
    state: summary.regressed > 0 ? "failure" : "success",
    description: parts.join(", "),
  };
}

/** "1 regressed" and "2 improved", for those that happened. */
function changeCounts(summary: Summary): string[] {
  const parts: string[] = [];
  if (summary.regressed > 0) parts.push(`${summary.regressed} regressed`);
  if (summary.improved > 0) parts.push(`${summary.improved} improved`);
  return parts;
}

/** One column of the table: a metric measured on one architecture. */
interface Column {
  metric: Metric;
  label: string;
  url: string;
  comparison: Comparison;
  rows: ReadonlyMap<string, Row>;
}

/** A benchmark's row in the table, with its result in each column. */
interface Line {
  benchmark: string;
  cells: (Row | undefined)[];
}

function renderBody(reports: readonly ArchReport[], compact: boolean): string {
  const columns = columnsOf(reports);
  const lines = linesOf(columns);
  const changed = lines.filter((line) => line.cells.some((cell) => cell !== undefined && isChanged(cell)));
  const others = lines.filter((line) => !changed.includes(line));
  // With a single column there's room for the counts themselves.
  const detailed = columns.length === 1;
  const url = reports[0]?.run.url ?? "";

  const out: string[] = [...hardBreaks([...measuredLines(reports), baselineLine(reports)]), ""];
  out.push(...table(columns, changed, MAX_CHANGED_ROWS, url, detailed, true), "");
  if (!compact && others.length > 0) {
    out.push(`<details><summary>${othersLabel(others)}</summary>`, "");
    out.push(...table(columns, others, MAX_DETAIL_ROWS, url, detailed, false), "", "</details>", "");
  }
  out.push(fullReportLinks(columns), "");
  return out.join("\n");
}

/** Columns in `METRICS` order, then architecture order. Labels name only what varies. */
function columnsOf(reports: readonly ArchReport[]): Column[] {
  const metrics = measuredMetrics(reports);
  const columns: Column[] = [];
  for (const metric of metrics) {
    for (const report of reports) {
      const entry = report.comparisons.find((candidate) => candidate.metric === metric);
      if (entry === undefined) continue;
      const parts = [metrics.length > 1 ? METRIC_LABEL[metric] : null, reports.length > 1 ? report.run.arch : null];
      columns.push({
        metric,
        label: parts.filter((part) => part !== null).join(" ") || METRIC_LABEL[metric],
        url: metricUrl(report.run.url, metric),
        comparison: entry.comparison,
        rows: new Map(entry.comparison.rows.map((row) => [row.benchmark, row])),
      });
    }
  }
  return columns;
}

/** Every benchmark once, regressions first, then improvements, each by its largest change. */
function linesOf(columns: readonly Column[]): Line[] {
  const names = new Set<string>();
  for (const column of columns) for (const row of column.comparison.rows) names.add(row.benchmark);
  const lines = [...names].map((benchmark) => ({
    benchmark,
    cells: columns.map((column) => column.rows.get(benchmark)),
  }));
  const rank = (line: Line) => {
    const statuses = line.cells.map((cell) => cell?.status);
    return statuses.includes("regressed") ? 0 : statuses.includes("improved") ? 1 : 2;
  };
  const magnitude = (line: Line) => Math.max(0, ...line.cells.map((cell) => Math.abs(cell?.change ?? 0)));
  return lines.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      magnitude(b) - magnitude(a) ||
      (a.benchmark < b.benchmark ? -1 : a.benchmark > b.benchmark ? 1 : 0),
  );
}

function isChanged(row: Row): boolean {
  return row.status === "regressed" || row.status === "improved";
}

/** Names the collapsed benchmarks, calling out any that are new or weren't run. */
function othersLabel(others: readonly Line[]): string {
  const count = (status: Row["status"]) =>
    others.filter((line) => line.cells.some((cell) => cell?.status === status)).length;
  const notes = [`${count("new")} new`, `${count("not-measured")} not run`].filter((note) => !note.startsWith("0 "));
  if (notes.length === 0) return plural(others.length, "unchanged benchmark");
  return `${plural(others.length, "other benchmark")} (${notes.join(", ")})`;
}

function table(
  columns: readonly Column[],
  lines: readonly Line[],
  limit: number,
  url: string,
  detailed: boolean,
  geomean: boolean,
): string[] {
  const out: string[] = [];
  if (detailed) {
    out.push("| Benchmark | Baseline | Measured | Change |", "| --- | ---: | ---: | ---: |");
  } else {
    out.push(
      `| Benchmark | ${columns.map((column) => column.label).join(" | ")} |`,
      `| --- |${" ---: |".repeat(columns.length)}`,
    );
  }
  for (const line of lines.slice(0, limit)) {
    const cells = line.cells.map((row, i) => changeCell(row, columns[i].metric));
    if (detailed) {
      const row = line.cells[0];
      const base = row?.base == null ? "" : formatCount(row.base.value);
      const head = row?.head == null ? "" : formatCount(row.head);
      out.push(`| ${code(line.benchmark)} | ${base} | ${head} | ${cells[0]} |`);
    } else {
      out.push(`| ${code(line.benchmark)} | ${cells.join(" | ")} |`);
    }
  }
  if (geomean && columns.some((column) => column.comparison.summary.geomeanChange !== null)) {
    const means = columns.map(({ comparison: { summary } }) =>
      summary.geomeanChange === null ? "" : `_${formatChange(summary.geomeanChange)}_`,
    );
    out.push(detailed ? `| _Geometric mean_ | | | ${means[0]} |` : `| _Geometric mean_ | ${means.join(" | ")} |`);
  }
  if (lines.length > limit) {
    out.push("", `${lines.length - limit} more in the [full report](${url}).`);
  }
  if (out.length === 2) return [];
  return out;
}

function changeCell(row: Row | undefined, metric: Metric): string {
  if (row === undefined) return "";
  // A new benchmark has nothing to compare with, so the cell shows what it measured.
  if (row.status === "new") return row.head === null ? "new" : `${formatValue(metric, row.head)} (new)`;
  if (row.status === "not-measured") return "not run";
  if (row.change === null) return "";
  const text = formatChange(row.change);
  if (row.status === "regressed") return `🔴 **${text}**`;
  if (row.status === "improved") return `🟢 **${text}**`;
  return text;
}

function fullReportLinks(columns: readonly Column[]): string {
  if (columns.length === 1) return `[View the full report](${columns[0].url})`;
  return `Full reports: ${columns.map((column) => `[${column.label}](${column.url})`).join(" · ")}`;
}

/** The run page shows instructions unless the link asks for another metric. */
function metricUrl(url: string, metric: Metric): string {
  return metric === "instructions" ? url : `${url}${url.includes("?") ? "&" : "?"}metric=${metric}`;
}

function commitLink(run: RunContext, sha: string): string {
  return `[\`${shortSha(sha)}\`](https://github.com/${run.repository}/commit/${sha})`;
}

function measuredText(run: RunContext): string {
  if (run.prNumber !== null && run.headSha !== null && run.baseSha !== null) {
    return `${commitLink(run, run.headSha)} merged into ${commitLink(run, run.baseSha)}`;
  }
  return commitLink(run, run.sha);
}

/** One line when every architecture measured the same commit, which is the usual case. */
function measuredLines(reports: readonly ArchReport[]): string[] {
  const texts = reports.map((report) => measuredText(report.run));
  if (new Set(texts).size <= 1) return texts.length === 0 ? [] : [`Measured ${texts[0]}.`];
  return reports.map((report, index) => `Measured ${texts[index]} on ${report.run.arch}.`);
}

/** Separate lines render as one paragraph unless they end with a hard break. */
function hardBreaks(lines: readonly string[]): string[] {
  return lines.map((line, index) => (index < lines.length - 1 ? `${line}<br>` : line));
}

function baselineLine(reports: readonly ArchReport[]): string {
  const run = reports[0]?.run;
  const baselines = baselineCommits(
    reports.flatMap((report) => report.comparisons.flatMap((entry) => entry.comparison.rows)),
  );
  if (run === undefined || baselines.length === 0) return "No baseline found.";
  const [nearest, ...others] = baselines;
  let text = `Compared with ${commitLink(run, nearest.sha)}`;
  if (nearest.depth === null) text += " (the previous run on the default branch that measured them)";
  else if (nearest.depth > 0) text += ` (${plural(nearest.depth, "commit")} before the base)`;
  if (others.length > 0) text += ` and ${plural(others.length, "older commit")} for some benchmarks`;
  return `${text}.`;
}

/** Each baseline commit once, nearest first. Earlier runs beyond the ancestors come last. */
function baselineCommits(rows: readonly Row[]): { sha: string; depth: number | null }[] {
  const bySha = new Map<string, number | null>();
  for (const row of rows) {
    if (row.base !== null) bySha.set(row.base.sha, row.base.depth);
  }
  return [...bySha]
    .map(([sha, depth]) => ({ sha, depth }))
    .sort((a, b) => (a.depth ?? Infinity) - (b.depth ?? Infinity));
}

/**
 * A name as inline code in a table cell. The fence is one backtick longer than the longest run of
 * backticks in the name, so nothing in the name can close it, and pipes are escaped for the table.
 */
export function code(name: string): string {
  const escaped = name.replaceAll("|", "\\|");
  const longest = Math.max(0, ...(name.match(/`+/g) ?? []).map((run) => run.length));
  if (longest === 0) return `\`${escaped}\``;
  const fence = "`".repeat(longest + 1);
  return `${fence} ${escaped} ${fence}`;
}

function distinctBenchmarks(reports: readonly ArchReport[], status: Row["status"]): number {
  const names = new Set<string>();
  for (const report of reports) {
    for (const { comparison } of report.comparisons) {
      for (const row of comparison.rows) {
        if (row.status === status) names.add(row.benchmark);
      }
    }
  }
  return names.size;
}

function formatThreshold(): string {
  return `${THRESHOLD * 100}%`;
}
