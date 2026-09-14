"use client";

import { CheckCircle2, Loader2, Play, Radio, SquareSlash, XCircle } from "lucide-react";
import { formatDurationEstimate } from "@/lib/format-duration";

export type StudioStatus = "idle" | "saving" | "generating" | "completed" | "failed" | "cancelled";

interface StatusPanelProps {
  status: StudioStatus;
  error?: string;
  completedChunks?: number;
  totalChunks?: number;
  progressMessage?: string;
  /** Seconds left, from the pace observed in this run (or the machine's measured throughput). */
  etaSeconds?: number;
  /** A stopped/failed job that left a checkpoint - offer to continue instead of starting over. */
  resumable?: { completedChunks: number; totalChunks: number };
  resuming?: boolean;
  onResume?: () => void;
}

const labels: Record<StudioStatus, string> = {
  idle: "Idle",
  saving: "Saving script",
  generating: "Generating audio",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled"
};

export function StatusPanel({ status, error, completedChunks, totalChunks, progressMessage, etaSeconds, resumable, resuming, onResume }: StatusPanelProps) {
  const Icon = status === "completed" ? CheckCircle2 : status === "failed" ? XCircle : status === "cancelled" ? SquareSlash : status === "idle" ? Radio : Loader2;
  const total = totalChunks ?? 0;
  const completed = completedChunks ?? 0;
  const percent = total > 0 ? Math.min(100, Math.round((completed / total) * 100)) : 0;
  const showProgress = (status === "generating" || status === "failed" || status === "cancelled") && total > 0;

  return (
    <section className="studio-card-bg rounded-[2.2rem] border border-white/10 p-5">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="grid h-10 w-10 place-items-center rounded-2xl bg-studio-accent/10 text-studio-accent">
            <Icon size={19} className={status === "saving" || status === "generating" ? "animate-spin" : ""} />
          </div>
          <h2 className="text-lg font-semibold text-studio-text">Status</h2>
        </div>
        <span
          className={`rounded-full px-3 py-1 text-xs font-semibold ${
            status === "completed"
              ? "bg-emerald-400/15 text-emerald-800"
              : status === "failed"
                ? "bg-red-400/15 text-red-700"
                : status === "cancelled"
                  ? "bg-amber-400/15 text-amber-800"
                  : "bg-studio-border text-studio-muted"
          }`}
        >
          {labels[status]}
        </span>
      </div>
      <p className="mt-3 text-sm text-studio-muted">
        {status === "idle" && "Waiting for a valid script."}
        {status === "saving" && "Writing Markdown files into local storage."}
        {status === "generating" && (progressMessage || "Generating audio through the selected provider.")}
        {status === "completed" && "Audio is ready for preview and download."}
        {status === "failed" && (error || "Something went wrong.")}
        {status === "cancelled" && "Generation stopped. Nothing was charged to the engine after this point."}
      </p>
      {showProgress && (
        <ChunkProgress completed={completed} total={total} percent={percent} failed={status === "failed"} />
      )}
      {status === "generating" && etaSeconds !== undefined && etaSeconds > 0 && (
        <p className="mt-2 text-xs text-studio-muted">About {formatDurationEstimate(etaSeconds)} left</p>
      )}
      {(status === "failed" || status === "cancelled") && resumable && onResume && (
        <button
          type="button"
          onClick={onResume}
          disabled={resuming}
          className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-[1.4rem] bg-studio-accent px-4 py-3 text-sm font-semibold text-white disabled:opacity-50"
        >
          <Play size={15} />
          {resuming
            ? "Resuming..."
            : resumable.completedChunks > 0
              ? `Resume from segment ${resumable.completedChunks + 1} of ${resumable.totalChunks} (keeps ${resumable.completedChunks} done)`
              : "Resume"}
        </button>
      )}
    </section>
  );
}

// Visual chunk cells: each chunk is one cell whose state is derived from the counts. This is the
// "motion-as-teaching" layer — you see *which* chunk is in flight at a glance, instead of parsing
// "Segment 3 of 5". The precise text caption is kept below it for screen readers + exact reading.
//
// State derivation (no new props needed):
//   - index < completed            -> done (filled)
//   - index === completed          -> in flight (pulsing)
//   - index > completed            -> queued (faint)
// Only renders during `generating`; on failure the panel's error text takes over instead.
//
// Cap visible cells at 12 so a 50-chunk script doesn't render 50 cells. Past the cap we render
// proportional grouped segments (still visually informative, no layout blowup). Respects
// prefers-reduced-motion: the in-flight pulse collapses to a steady accent fill.
const MAX_VISIBLE_CELLS = 12;

interface ChunkProgressProps {
  completed: number;
  total: number;
  percent: number;
  failed?: boolean;
}

function ChunkProgress({ completed, total, percent, failed }: ChunkProgressProps) {
  // Build the per-chunk state list, then down-sample to MAX_VISIBLE_CELLS if needed.
  // On failure, the in-flight chunk (index === completed) is marked "failed" so you can SEE which
  // segment broke instead of just reading the error text. Done/queued chunks keep their states.
  type CellState = "done" | "active" | "failed" | "queued";
  const fullStates: CellState[] = [];
  for (let i = 0; i < total; i += 1) {
    if (i < completed) fullStates.push("done");
    else if (i === completed) fullStates.push(failed ? "failed" : "active");
    else fullStates.push("queued");
  }

  const cells = downsampleStates(fullStates, MAX_VISIBLE_CELLS);
  const failingSegment = Math.min(completed + 1, total);

  return (
    <div className="mt-4 grid gap-2">
      <div className="flex gap-1.5" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} aria-label={failed ? `Failed at segment ${failingSegment} of ${total}` : `Segment ${failingSegment} of ${total}`}>
        {cells.map((state, index) => (
          <span
            key={index}
            title={cellTitle(state)}
            className={`h-2.5 flex-1 rounded-full transition-colors duration-300 ${cellClassName(state)}`}
          />
        ))}
      </div>
      <span className={`text-xs font-medium ${failed ? "text-red-600" : "text-studio-muted"}`}>
        {failed ? `Failed at segment ${failingSegment} of ${total}` : `Segment ${failingSegment} of ${total} · ${percent}%`}
      </span>
    </div>
  );
}

function cellClassName(state: "done" | "active" | "failed" | "queued") {
  if (state === "done") return "bg-studio-accent";
  if (state === "active") {
    // Pulses under normal motion; holds a steady strong accent when the user prefers reduced motion.
    return "bg-studio-accent/50 motion-safe:animate-pulse";
  }
  if (state === "failed") return "bg-red-500";
  return "bg-studio-border";
}

function cellTitle(state: "done" | "active" | "failed" | "queued") {
  if (state === "done") return "Done";
  if (state === "active") return "Generating";
  if (state === "failed") return "Failed";
  return "Queued";
}

// Down-sample a state list to at most `max` cells by merging neighbors. The merge rule preserves
// the most informative state in each bucket so the in-flight/failed cell is never hidden:
// "failed" beats "active" beats "done" beats "queued".
function downsampleStates(states: ("done" | "active" | "failed" | "queued")[], max: number) {
  if (states.length <= max) return states;

  const out: ("done" | "active" | "failed" | "queued")[] = [];
  const bucketSize = states.length / max;
  for (let i = 0; i < max; i += 1) {
    const start = Math.floor(i * bucketSize);
    const end = Math.max(start + 1, Math.floor((i + 1) * bucketSize));
    const bucket = states.slice(start, end);
    out.push(
      bucket.includes("failed")
        ? "failed"
        : bucket.includes("active")
          ? "active"
          : bucket.includes("done")
            ? "done"
            : "queued"
    );
  }
  return out;
}
