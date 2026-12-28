import { METRICS, type Arch, type Metric } from "./constants";
import { CYCLES_NOISE, THRESHOLD, type Comparison, type MetricComparison, type Row, type Summary } from "./compare";
import {
  METRIC_LABEL,
  METRIC_NOUN,
  formatChange,
  formatCount,
  formatList,
  formatStep,
  formatValue,
  plural,
  shortSha,
} from "./format";

export const COMMENT_MARKER = "<!-- seabed-report -->";

/** GitHub rejects comment bodies over 65,536 characters. */
const MAX_COMMENT_LENGTH = 60_000;
const MAX_CHANGED_ROWS = 100;
/** How many changed rows to try, in turn, while a comment is too long. */
const COMPACT_ROWS = [MAX_CHANGED_ROWS, 50, 25, 10];
const MAX_DETAIL_ROWS = 50;
const MAX_INLINE_FILES = 5;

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
  const regressed = changedBenchmarks(reports, "regressed");
  const improved = changedBenchmarks(reports, "improved");
  const noise = noisyBenchmarks(reports);
  const quiet = `by more than ${formatThreshold()}${noise > 0 ? ", apart from noise in estimated cycles" : ""}.`;
  if (prNumber !== null) {
    const subject = `Merging #${prNumber} will`;
    if (regressed !== null && improved !== null) return `${subject} regress ${regressed} and improve ${improved}.`;
    if (regressed !== null) return `${subject} regress ${regressed}.`;
    if (improved !== null) return `${subject} improve ${improved}.`;
    return `${subject} not change any benchmark ${quiet}`;
  }
  if (regressed !== null && improved !== null) return `Regressed ${regressed} and improved ${improved}.`;
  if (regressed !== null) return `Regressed ${regressed}.`;
  if (improved !== null) return `Improved ${improved}.`;
  return `No benchmark changed ${quiet}`;
}

export const FORK_NOTE =
  "> Measured by a workflow run from a fork. Seabed read these counts from GitHub, but the pull request's code produced them, so they never become a baseline.";

/** The note for reports that include a fork's run, as lines to insert. */
function forkNote(reports: readonly ArchReport[]): string[] {
  return reports.some((report) => report.run.trusted === false) ? [FORK_NOTE, ""] : [];
}

/** Explains cycles that moved without counting, as lines to insert. */
function noiseNote(reports: readonly ArchReport[]): string[] {
  const noise = noisyBenchmarks(reports);
  if (noise === 0) return [];
  return [
    `> Estimated cycles moved by ${formatThreshold()} to ${CYCLES_NOISE * 100}% on ${plural(noise, "benchmark")} whose instructions didn't change. That's usually memory layout, so it doesn't count.`,
    "",
  ];
}

/** The note on a comment whose pull request has a newer commit than the one it measured. */
export function outdatedNote(repository: string, headSha: string): string {
  return `> **Outdated:** Seabed has no results for the latest commit, [\`${shortSha(headSha)}\`](https://github.com/${repository}/commit/${headSha}). Its benchmarks may still be running, be waiting for approval, or not have been triggered.`;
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
    ...noiseNote([report]),
    renderBody([report]),
  ].join("\n");
}

/**
 * One sticky comment per pull request, with every architecture and metric. `newerSha` names the
 * pull request's latest commit when it has no results yet.
 */
export function renderPullComment(prNumber: number, reports: readonly ArchReport[], newerSha?: string): string {
  let comment = pullComment(prNumber, reports, newerSha);
  for (const maxChanged of COMPACT_ROWS) {
    if (comment.length <= MAX_COMMENT_LENGTH) break;
    comment = pullComment(prNumber, reports, newerSha, maxChanged);
  }
  return comment;
}

function pullComment(
  prNumber: number,
  reports: readonly ArchReport[],
  newerSha: string | undefined,
  maxChanged?: number,
): string {
  return [
    COMMENT_MARKER,
    `## ${title(reports)}`,
    "",
    `**${headline(reports, prNumber)}**`,
    "",
    ...(newerSha === undefined || reports.length === 0 ? [] : [outdatedNote(reports[0].run.repository, newerSha), ""]),
    ...forkNote(reports),
    ...noiseNote(reports),
    renderBody(reports, maxChanged),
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
  return {
    state,
    description: changed.length > 0 ? changed.join("; ") : quietStatus(entries.map((entry) => entry.summary)),
  };
}

function summaryStatus(summary: Summary): CommitStatus {
  if (!summary.baselineFound) return { state: "success", description: "No baseline yet" };
  const parts = changeCounts(summary);
  if (parts.length === 0) parts.push(quietStatus([summary]));
  if (summary.geomeanChange !== null) parts.push(`geomean ${formatChange(summary.geomeanChange)}`);
  return {
    state: summary.regressed > 0 ? "failure" : "success",
    description: parts.join(", "),
  };
}

function quietStatus(summaries: readonly Summary[]): string {
  const noisy = summaries.some((summary) => (summary.noise ?? 0) > 0);
  return `No changes over ${formatThreshold()}${noisy ? " beyond noise" : ""}`;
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

/** With `maxChanged`, a shorter body: at most that many changed rows, and nothing collapsed. */
function renderBody(reports: readonly ArchReport[], maxChanged?: number): string {
  const columns = columnsOf(reports);
  const url = reports[0]?.run.url ?? "";
  const out: string[] = [...hardBreaks([...measuredLines(reports), baselineLine(reports)]), ""];
  // Sizes are of files, not benchmarks, so sharing a table would leave most of its cells empty.
  const isSize = (column: Column) => column.metric === "size";
  out.push(
    ...section(
      "Benchmark",
      columns.filter((column) => !isSize(column)),
      url,
      maxChanged,
    ),
  );
  out.push(...section("File", columns.filter(isSize), url, maxChanged));
  out.push(fullReportLinks(columns), "");
  return out.join("\n");
}

/** What changed in a table, then everything else collapsed below it. */
function section(
  heading: "Benchmark" | "File",
  columns: readonly Column[],
  url: string,
  maxChanged?: number,
): string[] {
  if (columns.length === 0) return [];
  const lines = linesOf(columns);
  // With a single column there's room for the counts themselves.
  const layout: Layout = { heading, columns, url, detailed: columns.length === 1 };
  // A few files fit without collapsing any.
  if (heading === "File" && lines.length <= MAX_INLINE_FILES) {
    return [...table(layout, lines, MAX_INLINE_FILES, lines.length > 1), ""];
  }
  const changed = lines.filter((line) => line.cells.some((cell) => cell !== undefined && isChanged(cell)));
  const others = lines.filter((line) => !changed.includes(line));
  const out = [...table(layout, changed, maxChanged ?? MAX_CHANGED_ROWS, true), ""];
  if (maxChanged !== undefined || others.length === 0) return out;
  // Rows of zeros say nothing, so they're only counted.
  const moved = others.filter((line) => !line.cells.every(isIdentical));
  const identical = others.length - moved.length;
  const noun = heading.toLowerCase();
  if (moved.length === 0) return [...out, `${plural(identical, noun)} didn't change.`, ""];
  out.push(`<details><summary>${othersLabel(others, noun)}</summary>`, "");
  out.push(...table(layout, moved, MAX_DETAIL_ROWS, false), "");
  if (identical > 0) out.push(`${plural(identical, `other ${noun}`)} didn't change.`, "");
  return [...out, "</details>", ""];
}

/** Whether a cell is empty or would show ±0.00%. */
function isIdentical(row: Row | undefined): boolean {
  return row === undefined || (row.change !== null && formatChange(row.change) === formatChange(0));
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
function othersLabel(others: readonly Line[], noun: string): string {
  const count = (status: Row["status"]) =>
    others.filter((line) => line.cells.some((cell) => cell?.status === status)).length;
  const notes = [`${count("new")} new`, `${count("not-measured")} not run`].filter((note) => !note.startsWith("0 "));
  if (notes.length === 0) return plural(others.length, `unchanged ${noun}`);
  return `${plural(others.length, `other ${noun}`)} (${notes.join(", ")})`;
}

interface Layout {
  heading: string;
  columns: readonly Column[];
  url: string;
  /** One column, shown with its baseline and measured counts. */
  detailed: boolean;
}

function table(layout: Layout, lines: readonly Line[], limit: number, geomean: boolean): string[] {
  const { heading, columns, url, detailed } = layout;
  const out: string[] = [];
  if (detailed) {
    out.push(`| ${heading} | Baseline | Measured | Change |`, "| --- | ---: | ---: | ---: |");
  } else {
    out.push(
      `| ${heading} | ${columns.map((column) => column.label).join(" | ")} |`,
      `| --- |${" ---: |".repeat(columns.length)}`,
    );
  }
  for (const line of lines.slice(0, limit)) {
    const cells = line.cells.map((row, i) => changeCell(row, columns[i].metric, detailed));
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

/** `detailed` tables show the values in columns of their own. */
function changeCell(row: Row | undefined, metric: Metric, detailed: boolean): string {
  if (row === undefined) return "";
  // A new benchmark has nothing to compare with, so the cell shows what it measured.
  if (row.status === "new") return detailed || row.head === null ? "new" : `${formatValue(metric, row.head)} (new)`;
  if (row.status === "not-measured") return "not run";
  if (row.change === null) return "";
  const text = formatChange(row.change);
  if (!isChanged(row)) return text;
  const step =
    detailed || row.head === null || row.base === null ? "" : ` (${formatStep(metric, row.base.value, row.head)})`;
  return `${row.status === "regressed" ? "🔴" : "🟢"} **${text}**${step}`;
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

/** The benchmarks with a status and the metrics that gave it, as in "2 benchmarks (allocations)", or null. */
function changedBenchmarks(reports: readonly ArchReport[], status: "regressed" | "improved"): string | null {
  const names = new Set<string>();
  const metrics = new Set<Metric>();
  for (const report of reports) {
    for (const { metric, comparison } of report.comparisons) {
      for (const row of comparison.rows) {
        if (row.status !== status) continue;
        names.add(row.benchmark);
        metrics.add(metric);
      }
    }
  }
  if (names.size === 0) return null;
  // With a single metric, the title already names it.
  const measured = new Set(reports.flatMap((report) => report.comparisons.map(({ metric }) => metric)));
  if (measured.size === 1) return plural(names.size, "benchmark");
  const nouns = METRICS.filter((metric) => metrics.has(metric)).map((metric) => METRIC_NOUN[metric]);
  return `${plural(names.size, "benchmark")} (${nouns.join(", ")})`;
}

/** How many distinct benchmarks have cycles that moved without counting. */
function noisyBenchmarks(reports: readonly ArchReport[]): number {
  const rows = reports.flatMap((report) => report.comparisons.flatMap(({ comparison }) => comparison.rows));
  return new Set(rows.filter((row) => row.noise).map((row) => row.benchmark)).size;
}

function formatThreshold(): string {
  return `${THRESHOLD * 100}%`;
}
