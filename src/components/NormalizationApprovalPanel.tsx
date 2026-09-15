"use client";

import { CheckCircle2 } from "lucide-react";
import type { BurmeseNormalizationResult } from "@/lib/types";

interface Props {
  result?: BurmeseNormalizationResult;
  approved: boolean;
  onApprove: () => void;
}

// Shows how the script will be spoken. It only asks for a decision when there is one to make:
// a script spoken exactly as typed gets a one-line confirmation and no button. When numbers are
// read aloud or Zawgyi is converted, the changes are listed and approved once - the approval then
// holds across edits until the set of changes itself differs.
export function NormalizationApprovalPanel({ result, approved, onApprove }: Props) {
  if (!result) return null;

  if (result.changes.length === 0) {
    return (
      <section className="studio-card-bg flex items-center gap-2 rounded-[2.2rem] border border-white/10 px-5 py-3 text-sm text-studio-muted">
        <CheckCircle2 size={16} className="shrink-0 text-studio-accent" />
        Burmese pronunciation: spoken exactly as written. Nothing to approve.
      </section>
    );
  }

  return (
    <section className="studio-card-bg rounded-[2.2rem] border border-white/10 p-5">
      <h2 className="text-lg font-semibold text-studio-text">Burmese Pronunciation</h2>
      <p className="text-sm text-studio-muted">
        {result.changes.length} change{result.changes.length === 1 ? "" : "s"} before speaking. Numbers are read in
        Burmese and Zawgyi is converted to Unicode.
      </p>
      <ul className="mt-3 flex flex-wrap gap-1.5">
        {result.changes.slice(0, 24).map((change) => (
          <li
            key={`${change.source}-${change.spoken}`}
            title={change.reason}
            className="studio-soft-chip-bg rounded-full border border-white/10 px-2 py-0.5 text-[11px] text-studio-text"
          >
            {change.source} → {change.spoken}
          </li>
        ))}
        {result.changes.length > 24 && <li className="px-1 text-[11px] text-studio-muted">+{result.changes.length - 24} more</li>}
      </ul>
      <details className="mt-3">
        <summary className="cursor-pointer text-xs font-semibold text-studio-muted">Show the full text that will be spoken</summary>
        <textarea
          readOnly
          value={result.normalizedScript}
          className="studio-control-bg mt-2 min-h-36 w-full rounded-2xl border border-white/10 px-4 py-3 text-sm leading-6 text-studio-text"
        />
      </details>
      <button
        type="button"
        onClick={onApprove}
        disabled={approved}
        className={`mt-3 inline-flex w-full items-center justify-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold ${
          approved ? "bg-emerald-100 text-emerald-800" : "bg-studio-accent text-white"
        }`}
      >
        <CheckCircle2 size={16} /> {approved ? "Pronunciation approved" : "Approve pronunciation"}
      </button>
    </section>
  );
}
