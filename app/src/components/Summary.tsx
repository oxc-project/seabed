import type { Summaries, Summary } from "../compare";
import { METRICS } from "../constants";
import { METRIC_LABEL } from "../format";

const ICONS = { regressed: "▲", improved: "▼", new: "●", "not-measured": "○", unchanged: "–" } as const;

/** Each measured metric's changes. A run that measured only instruction counts shows them unlabeled. */
export function SummaryChips({ summaries }: { summaries: Summaries | null }) {
  const measured = METRICS.flatMap((metric) => {
    const summary = summaries?.[metric];
    return summary === undefined ? [] : [{ metric, summary }];
  });
  if (measured.length === 0) return <span className="muted">Pending</span>;
  if (measured.length === 1 && measured[0].metric === "instructions")
    return <MetricChips summary={measured[0].summary} />;
  return (
    <span className="chips">
      {measured.map(({ metric, summary }) => (
        <span key={metric} className="chips">
          <span className="muted">{METRIC_LABEL[metric]}:</span>
          <MetricChips summary={summary} />
        </span>
      ))}
    </span>
  );
}

function MetricChips({ summary }: { summary: Summary }) {
  if (!summary.baselineFound) return <span className="muted">No baseline yet</span>;
  const chips = [
    { key: "regressed", count: summary.regressed, label: "regressed" },
    { key: "improved", count: summary.improved, label: "improved" },
    { key: "new", count: summary.new, label: "new" },
  ] as const;
  const shown = chips.filter((chip) => chip.count > 0);
  if (shown.length === 0) {
    return (
      <span className={`chip chip-unchanged`}>
        <span className="chip-icon" aria-hidden="true">
          {ICONS.unchanged}
        </span>
        No changes
      </span>
    );
  }
  return (
    <span className="chips">
      {shown.map((chip) => (
        <span key={chip.key} className={`chip chip-${chip.key}`}>
          <span className="chip-icon" aria-hidden="true">
            {ICONS[chip.key]}
          </span>
          {chip.count} {chip.label}
        </span>
      ))}
    </span>
  );
}

export function StatusLabel({ status }: { status: keyof typeof ICONS }) {
  const label = status === "not-measured" ? "not measured" : status;
  return (
    <span className={`chip chip-${status}`}>
      <span className="chip-icon" aria-hidden="true">
        {ICONS[status]}
      </span>
      {label}
    </span>
  );
}
