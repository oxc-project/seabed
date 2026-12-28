import type { ReactNode } from "react";
import type { Status, Summaries, Summary } from "../compare";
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
  const chips = (["regressed", "improved", "new"] as const).filter((status) => summary[status] > 0);
  if (chips.length === 0) return <Chip status="unchanged">No changes</Chip>;
  return (
    <span className="chips">
      {chips.map((status) => (
        <Chip key={status} status={status}>
          {summary[status]} {status}
        </Chip>
      ))}
    </span>
  );
}

function Chip({ status, children }: { status: Status; children: ReactNode }) {
  return (
    <span className={`chip chip-${status}`}>
      <span className="chip-icon" aria-hidden="true">
        {ICONS[status]}
      </span>
      {children}
    </span>
  );
}

export function StatusLabel({ status }: { status: Status }) {
  return <Chip status={status}>{status === "not-measured" ? "not measured" : status}</Chip>;
}
