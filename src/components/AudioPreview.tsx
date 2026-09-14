"use client";

import { Download, Volume2 } from "lucide-react";

interface AudioResult {
  audioUrl: string;
  filename: string;
  provider: string;
  createdAt: string;
  /** Segments still flagged by the consistency check after the automatic retries. */
  flaggedSegments?: number;
}

interface AudioPreviewProps {
  result?: AudioResult;
}

// The job record stores a local ISO timestamp; showing it raw ("2026-09-09T14:07:07+06:30") is
// noise. Fall back to the raw value if it is ever not parseable.
function formatCreatedAt(value: string) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function AudioPreview({ result }: AudioPreviewProps) {
  return (
    <section className="studio-card-bg rounded-[2.2rem] border border-white/10 p-5">
      <div className="flex items-center gap-3">
        <div className="grid h-10 w-10 place-items-center rounded-2xl bg-studio-accent/10 text-studio-accent">
          <Volume2 size={19} />
        </div>
        <h2 className="text-lg font-semibold text-studio-text">Audio Preview</h2>
      </div>
      {result ? (
        <div className="mt-4 grid gap-4">
          <audio controls src={result.audioUrl} />
          {result.flaggedSegments ? (
            <p className="rounded-2xl border border-amber-300/60 bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900">
              {result.flaggedSegments === 1 ? "1 segment" : `${result.flaggedSegments} segments`} may sound different
              from the rest. Open{" "}
              <a href="/history" className="font-semibold underline">
                History › Segments
              </a>{" "}
              to listen and redo only {result.flaggedSegments === 1 ? "that one" : "those"} - the rest stay as they are.
            </p>
          ) : null}
          <div className="grid gap-1 text-sm text-studio-muted">
            <span className="break-all text-studio-text">{result.filename}</span>
            <span>Provider: {result.provider}</span>
            <span>Created: {formatCreatedAt(result.createdAt)}</span>
          </div>
          <a
            href={result.audioUrl}
            download={result.filename}
            className="studio-soft-chip-bg inline-flex items-center justify-center gap-2 rounded-[1.5rem] border border-white/10 px-4 py-3 text-sm font-semibold text-studio-text transition hover:border-studio-accent"
          >
            <Download size={17} />
            Download Audio
          </a>
        </div>
      ) : (
        <p className="mt-3 text-sm text-studio-muted">No audio generated yet.</p>
      )}
    </section>
  );
}
