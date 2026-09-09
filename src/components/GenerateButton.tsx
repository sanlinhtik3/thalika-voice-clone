"use client";

import { Square, WandSparkles } from "lucide-react";

interface GenerateButtonProps {
  disabled: boolean;
  loading: boolean;
  disabledReason?: string;
  label?: string;
  loadingLabel?: string;
  onClick: () => void;
  /** Shown only while loading. Omit on surfaces where a run cannot be stopped. */
  onCancel?: () => void;
  cancelling?: boolean;
}

export function GenerateButton({
  disabled,
  loading,
  disabledReason,
  label = "Generate Local Audio",
  loadingLabel = "Generating...",
  onClick,
  onCancel,
  cancelling = false,
}: GenerateButtonProps) {
  return (
    <div className="grid gap-2">
      <button
        type="button"
        disabled={disabled}
        onClick={onClick}
        title={disabled ? disabledReason : undefined}
        className="inline-flex w-full items-center justify-center gap-2 rounded-[1.6rem] bg-studio-accent px-5 py-4 font-semibold text-white shadow-lg shadow-emerald-100 transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-studio-border disabled:text-studio-muted disabled:shadow-none"
      >
        <WandSparkles size={18} />
        {loading ? loadingLabel : label}
      </button>
      {loading && onCancel && (
        <button
          type="button"
          onClick={onCancel}
          disabled={cancelling}
          className="inline-flex w-full items-center justify-center gap-2 rounded-[1.6rem] border border-red-300/60 px-5 py-3 text-sm font-semibold text-red-600 transition hover:border-red-400 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Square size={15} />
          {cancelling ? "Stopping..." : "Stop Generation"}
        </button>
      )}
      {disabled && disabledReason && <p className="px-2 text-sm font-medium text-amber-700">{disabledReason}</p>}
    </div>
  );
}
