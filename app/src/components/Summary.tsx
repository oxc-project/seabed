import type { Summary } from "../compare";

const ICONS = { regressed: "▲", improved: "▼", new: "●", "not-measured": "○", unchanged: "–" } as const;

export function SummaryChips({ summary }: { summary: Summary | null }) {
  if (summary === null) return <span className="muted">Pending</span>;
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
