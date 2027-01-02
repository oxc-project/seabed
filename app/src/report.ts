import { METRICS, type Arch, type Metric } from "./constants";
import { CYCLES_NOISE, THRESHOLD, isChanged, type MetricComparison, type Row, type Summary } from "./compare";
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

/** Every comparison's rows, whatever their metric and architecture. */
function rowsOf(reports: readonly ArchReport[]): Row[] {
  return reports.flatMap((report) => report.comparisons.flatMap(({ comparison }) => comparison.rows));
}

/** Names what the report covers, such as "Seabed instruction counts". */
function title(reports: readonly ArchReport[]): string {
  const measured = measuredMetrics(reports);
  return `Seabed ${formatList((measured.length > 0 ? measured : METRICS.slice(0, 1)).map((metric) => METRIC_NOUN[metric]))}`;
}

const VERB = { regressed: "regress", improved: "improve" } as const;

export function headline(reports: readonly ArchReport[], prNumber: number | null): string {
  if (!reports.some((report) => report.comparisons.some((entry) => entry.comparison.summary.baselineFound))) {
    return "No baseline yet: Seabed has no results for the base commit or its recent ancestors.";
  }
  const changes = (["regressed", "improved"] as const)
    .flatMap((status) => {
      const changed = changedBenchmarks(reports, status);
      return changed === null ? [] : [`${prNumber === null ? status : VERB[status]} ${changed}`];
    })
    .join(" and ");
  const quiet = `by more than ${formatThreshold()}${noisyBenchmarks(reports) > 0 ? ", apart from noise in estimated cycles" : ""}`;
  if (prNumber !== null) return `Merging #${prNumber} will ${changes || `not change any benchmark ${quiet}`}.`;
  return `${changes === "" ? `No benchmark changed ${quiet}` : changes[0].toUpperCase() + changes.slice(1)}.`;
}

export const FORK_NOTE =
  "> Measured by a workflow run from a fork. Seabed read these counts from GitHub, but the pull request's code produced them, so they never become a baseline.";

/** The note on a comment whose pull request has a newer commit than the one it measured. */
export function outdatedNote(repository: string, headSha: string): string {
  return `> **Outdated:** Seabed has no results for the latest commit, ${commitLink(repository, headSha)}. Its benchmarks may still be running, be waiting for approval, or not have been triggered.`;
}

/** Explains what the numbers alone would get wrong. `newerSha` is a later commit without results. */
function notesOf(reports: readonly ArchReport[], newerSha?: string): string[] {
  const notes: string[] = [];
  if (newerSha !== undefined && reports.length > 0) notes.push(outdatedNote(reports[0].run.repository, newerSha));
  if (reports.some((report) => report.run.trusted === false)) notes.push(FORK_NOTE);
  const noise = noisyBenchmarks(reports);
  if (noise > 0) {
    notes.push(
      `> Estimated cycles moved by ${formatThreshold()} to ${CYCLES_NOISE * 100}% on ${plural(noise, "benchmark")} whose instructions didn't change. That's usually memory layout, so it doesn't count.`,
    );
  }
  return notes;
}

function render(
  heading: string,
  reports: readonly ArchReport[],
  prNumber: number | null,
  newerSha?: string,
  maxChanged?: number,
): string {
  const blocks = [`## ${heading}`, `**${headline(reports, prNumber)}**`, ...notesOf(reports, newerSha)];
  return [...blocks, renderBody(reports, maxChanged)].join("\n\n");
}

/** The report for a single upload, used in the API response and the job summary. */
export function renderRunReport(report: ArchReport): string {
  // Most runs are amd64, so only another architecture is worth naming.
  const arch = report.run.arch === "amd64" ? "" : ` (${report.run.arch})`;
  return render(`${title([report])}${arch}`, [report], report.run.prNumber);
}

/**
 * One sticky comment per pull request, with every architecture and metric. `newerSha` names the
 * pull request's latest commit when it has no results yet.
 */
export function renderPullComment(prNumber: number, reports: readonly ArchReport[], newerSha?: string): string {
  const comment = (maxChanged?: number) =>
    `${COMMENT_MARKER}\n${render(title(reports), reports, prNumber, newerSha, maxChanged)}`;
  let body = comment();
  for (const maxChanged of COMPACT_ROWS) {
    if (body.length <= MAX_COMMENT_LENGTH) break;
    body = comment(maxChanged);
  }
  return body;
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
  geomeanChange: number | null;
  rows: ReadonlyMap<string, Row>;
}

/** A benchmark's row in the table, with its result in each column. */
interface Line {
  benchmark: string;
  cells: (Row | undefined)[];
}

/** With `maxChanged`, a shorter body: at most that many changed rows, and only links to the others. */
function renderBody(reports: readonly ArchReport[], maxChanged?: number): string {
  const columns = columnsOf(reports);
  // Sizes are of files, not benchmarks, so sharing a table would leave most of its cells empty.
  const [benchmarks, files] = [false, true].map((size) =>
    columns.filter((column) => (column.metric === "size") === size),
  );
  return [
    ...hardBreaks([...measuredLines(reports), baselineLine(reports)]),
    "",
    ...section("Benchmark", benchmarks, maxChanged),
    ...section("File", files, maxChanged),
    fullReportLinks(columns),
    "",
  ].join("\n");
}

/** What changed in a table, then everything else collapsed below it. */
function section(heading: "Benchmark" | "File", columns: readonly Column[], maxChanged?: number): string[] {
  if (columns.length === 0) return [];
  const lines = linesOf(columns);
  // A few files fit without collapsing any.
  if (heading === "File" && lines.length <= MAX_INLINE_FILES) {
    return [...table(heading, columns, lines, MAX_INLINE_FILES, lines.length > 1), ""];
  }
  const changed = lines.filter((line) => line.cells.some(isChanged));
  const others = lines.filter((line) => !line.cells.some(isChanged));
  const noun = heading.toLowerCase();
  const out = [...table(heading, columns, changed, maxChanged ?? MAX_CHANGED_ROWS, true), ""];
  if (others.length === 0) return out;
  if (maxChanged !== undefined) return [...out, omittedLinks(othersLabel(others, noun), columns, others), ""];
  // Rows of zeros say nothing, so they're only counted.
  const moved = others.filter((line) => !line.cells.every(isIdentical));
  const identical = others.length - moved.length;
  if (moved.length === 0) return [...out, `${plural(identical, noun)} didn't change.`, ""];
  out.push(`<details><summary>${othersLabel(others, noun)}</summary>`, "");
  out.push(...table(heading, columns, moved, MAX_DETAIL_ROWS, false), "");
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
        geomeanChange: entry.comparison.summary.geomeanChange,
        rows: new Map(entry.comparison.rows.map((row) => [row.benchmark, row])),
      });
    }
  }
  return columns;
}

/** Every benchmark once, regressions first, then improvements, each by its largest change. */
function linesOf(columns: readonly Column[]): Line[] {
  const names = new Set(columns.flatMap((column) => [...column.rows.keys()]));
  const lines = [...names].map((benchmark) => ({
    benchmark,
    cells: columns.map((column) => column.rows.get(benchmark)),
  }));
  const rank = (line: Line) => {
    const statuses = line.cells.map((cell) => cell?.status);
    return statuses.includes("regressed") ? 0 : statuses.includes("improved") ? 1 : 2;
  };
  const magnitude = (line: Line) => Math.max(0, ...line.cells.map((cell) => Math.abs(cell?.change ?? 0)));
  return lines.sort((a, b) => rank(a) - rank(b) || magnitude(b) - magnitude(a) || (a.benchmark < b.benchmark ? -1 : 1));
}

/** Names the collapsed benchmarks, calling out any that are new or weren't run. */
function othersLabel(others: readonly Line[], noun: string): string {
  const count = (status: Row["status"]) =>
    others.filter((line) => line.cells.some((cell) => cell?.status === status)).length;
  const notes = [`${count("new")} new`, `${count("not-measured")} not run`].filter((note) => !note.startsWith("0 "));
  if (notes.length === 0) return plural(others.length, `unchanged ${noun}`);
  return `${plural(others.length, `other ${noun}`)} (${notes.join(", ")})`;
}

/** With a single column there's room for the counts themselves, in columns of their own. */
function table(
  heading: string,
  columns: readonly Column[],
  lines: readonly Line[],
  limit: number,
  geomean: boolean,
): string[] {
  const detailed = columns.length === 1;
  const row = (name: string, cells: readonly string[]) => `| ${[name, ...cells].join(" | ")} |`;
  const labels = detailed ? ["Baseline", "Measured", "Change"] : columns.map((column) => column.label);
  const body = lines.slice(0, limit).map(({ benchmark, cells }) => {
    const [cell] = cells;
    const values = detailed
      ? [countCell(cell?.base?.value), countCell(cell?.head), changeCell(cell)]
      : cells.map((each, index) => changeCell(each, columns[index].metric));
    return row(code(benchmark), values);
  });
  const means = columns.map(({ geomeanChange }) => (geomeanChange === null ? "" : `_${formatChange(geomeanChange)}_`));
  if (geomean && means.some(Boolean)) body.push(row("_Geometric mean_", detailed ? ["", "", ...means] : means));
  if (body.length === 0) return [];
  if (lines.length > limit) body.push("", omittedLinks(`${lines.length - limit} more`, columns, lines.slice(limit)));
  return [row(heading, labels), `| --- |${" ---: |".repeat(labels.length)}`, ...body];
}

/**
 * Names the lines a table leaves out, such as "3 more", and links to the reports that list them. A
 * report covers one column, so when none has every line, each is linked with its share of them.
 */
function omittedLinks(name: string, columns: readonly Column[], lines: readonly Line[]): string {
  const links: { count: number; label: string; url: string }[] = [];
  let left = lines;
  while (left.length > 0) {
    const listed = columns.map((_, index) => left.filter((line) => isListed(line, index)));
    const most = Math.max(...listed.map((each) => each.length));
    const index = listed.findIndex((each) => each.length === most);
    const { label, url } = columns[index];
    // The run page opens with only the changed benchmarks when there are any.
    const hidden = listed[index].some((line) => !isChanged(line.cells[index]));
    links.push({ count: most, label, url: hidden ? withQuery(url, "filter=all") : url });
    left = left.filter((line) => !isListed(line, index));
  }
  if (links.length === 1) return `${name} in the [full report](${links[0].url}).`;
  const parts = links.map(({ count, label, url }) => `${count} in [${label}](${url})`);
  return `${name} in the full reports: ${parts.join(", ")}.`;
}

/** Whether a column's report shows why the line is in its table: its change, if it has one. */
function isListed(line: Line, index: number): boolean {
  return line.cells.some(isChanged) ? isChanged(line.cells[index]) : line.cells[index] !== undefined;
}

function countCell(value: number | null | undefined): string {
  return value == null ? "" : formatCount(value);
}

/** Pass `metric` to include the values, for tables that don't show them in columns of their own. */
function changeCell(row: Row | undefined, metric?: Metric): string {
  if (row === undefined) return "";
  const { status, head, base, change } = row;
  // A new benchmark has nothing to compare with, so the cell shows what it measured.
  if (status === "new") return metric === undefined || head === null ? "new" : `${formatValue(metric, head)} (new)`;
  if (status === "not-measured") return "not run";
  if (change === null) return "";
  if (!isChanged(row)) return formatChange(change);
  const step =
    metric === undefined || head === null || base === null ? "" : ` (${formatStep(metric, base.value, head)})`;
  return `${status === "regressed" ? "🔴" : "🟢"} **${formatChange(change)}**${step}`;
}

function fullReportLinks(columns: readonly Column[]): string {
  if (columns.length === 1) return `[View the full report](${columns[0].url})`;
  return `Full reports: ${columns.map((column) => `[${column.label}](${column.url})`).join(" · ")}`;
}

/** The run page shows instructions unless the link asks for another metric. */
function metricUrl(url: string, metric: Metric): string {
  return metric === "instructions" ? url : withQuery(url, `metric=${metric}`);
}

function withQuery(url: string, parameter: string): string {
  return `${url}${url.includes("?") ? "&" : "?"}${parameter}`;
}

function commitLink(repository: string, sha: string): string {
  return `[\`${shortSha(sha)}\`](https://github.com/${repository}/commit/${sha})`;
}

function measuredText({ repository, sha, prNumber, headSha, baseSha }: RunContext): string {
  if (prNumber !== null && headSha !== null && baseSha !== null) {
    return `${commitLink(repository, headSha)} merged into ${commitLink(repository, baseSha)}`;
  }
  return commitLink(repository, sha);
}

/** One line when every architecture measured the same commit, which is the usual case. */
function measuredLines(reports: readonly ArchReport[]): string[] {
  const texts = reports.map((report) => measuredText(report.run));
  if (new Set(texts).size === 1) return [`Measured ${texts[0]}.`];
  return reports.map((report, index) => `Measured ${texts[index]} on ${report.run.arch}.`);
}

/** Separate lines render as one paragraph unless they end with a hard break. */
function hardBreaks(lines: readonly string[]): string[] {
  return lines.map((line, index) => (index < lines.length - 1 ? `${line}<br>` : line));
}

function baselineLine(reports: readonly ArchReport[]): string {
  const [nearest, ...others] = baselineCommits(rowsOf(reports));
  if (nearest === undefined) return "No baseline found.";
  let text = `Compared with ${commitLink(reports[0].run.repository, nearest.sha)}`;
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
  const changes = reports.flatMap((report) =>
    report.comparisons.flatMap(({ metric, comparison }) =>
      comparison.rows.filter((row) => row.status === status).map(({ benchmark }) => ({ benchmark, metric })),
    ),
  );
  if (changes.length === 0) return null;
  const count = plural(new Set(changes.map(({ benchmark }) => benchmark)).size, "benchmark");
  // With a single metric, the title already names it.
  const measured = measuredMetrics(reports);
  if (measured.length === 1) return count;
  const changed = measured.filter((metric) => changes.some((change) => change.metric === metric));
  return `${count} (${changed.map((metric) => METRIC_NOUN[metric]).join(", ")})`;
}

/** How many distinct benchmarks have cycles that moved without counting. */
function noisyBenchmarks(reports: readonly ArchReport[]): number {
  return new Set(
    rowsOf(reports)
      .filter((row) => row.noise)
      .map((row) => row.benchmark),
  ).size;
}

function formatThreshold(): string {
  return `${THRESHOLD * 100}%`;
}
