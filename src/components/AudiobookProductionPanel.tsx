"use client";

import { BookOpenText, Check, Mic2 } from "lucide-react";
import { useMemo } from "react";
import { buildAudiobookPlan } from "@/lib/audiobook";
import type { ProductionMode } from "@/lib/types";

interface AudiobookProductionPanelProps {
  mode: ProductionMode;
  title: string;
  script: string;
  narrateChapterTitles: boolean;
  onModeChange: (mode: ProductionMode) => void;
  onNarrateChapterTitlesChange: (value: boolean) => void;
}

export function AudiobookProductionPanel({
  mode,
  title,
  script,
  narrateChapterTitles,
  onModeChange,
  onNarrateChapterTitlesChange,
}: AudiobookProductionPanelProps) {
  const plan = useMemo(
    () => buildAudiobookPlan(script, { fallbackTitle: title, narrateChapterTitles }),
    [narrateChapterTitles, script, title],
  );

  return (
    <section className="studio-card-bg rounded-[2.2rem] border border-white/10 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="grid h-10 w-10 place-items-center rounded-2xl bg-studio-accent/10 text-studio-accent">
            <BookOpenText size={19} />
          </div>
          <div>
            <h2 className="text-lg font-semibold text-studio-text">Production mode</h2>
            <p className="text-sm text-studio-muted">Choose a single voice over or a chapter-aware master.</p>
          </div>
        </div>
        <div className="studio-control-bg grid grid-cols-2 rounded-2xl border border-white/10 p-1">
          {([
            ["voice_over", "Voice over", Mic2],
            ["audiobook", "Audiobook", BookOpenText],
          ] as const).map(([value, label, Icon]) => (
            <button
              key={value}
              type="button"
              onClick={() => onModeChange(value)}
              className={`inline-flex items-center justify-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold transition ${
                mode === value ? "bg-studio-accent text-white" : "text-studio-muted hover:text-studio-text"
              }`}
              aria-pressed={mode === value}
            >
              <Icon size={15} />
              {label}
            </button>
          ))}
        </div>
      </div>

      {mode === "audiobook" && (
        <div className="mt-4 grid gap-3">
          <div className="studio-nested-card-bg rounded-[1.6rem] border border-white/10 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="font-semibold text-studio-text">
                  {plan.chapters.length || 1} chapter{plan.chapters.length === 1 ? "" : "s"}
                </p>
                <p className="mt-1 text-sm text-studio-muted">
                  Add <code className="font-semibold text-studio-text"># Chapter title</code> or <code className="font-semibold text-studio-text">## Chapter title</code> on its own line.
                </p>
              </div>
              <label className="studio-control-bg inline-flex cursor-pointer items-center gap-2 rounded-full border border-white/10 px-3 py-2 text-sm text-studio-muted">
                <input
                  type="checkbox"
                  checked={narrateChapterTitles}
                  onChange={(event) => onNarrateChapterTitlesChange(event.target.checked)}
                  className="sr-only"
                />
                <span className={`grid h-5 w-5 place-items-center rounded-md border ${narrateChapterTitles ? "border-studio-accent bg-studio-accent text-white" : "border-studio-border"}`}>
                  {narrateChapterTitles && <Check size={13} />}
                </span>
                Speak chapter titles
              </label>
            </div>
            {plan.chapters.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-2">
                {plan.chapters.slice(0, 8).map((chapter) => (
                  <span key={`${chapter.index}-${chapter.title}`} className="studio-soft-chip-bg rounded-full border border-white/10 px-3 py-1 text-xs text-studio-muted">
                    {chapter.index + 1}. {chapter.title}
                  </span>
                ))}
                {plan.chapters.length > 8 && (
                  <span className="studio-soft-chip-bg rounded-full border border-white/10 px-3 py-1 text-xs text-studio-muted">
                    +{plan.chapters.length - 8} more
                  </span>
                )}
              </div>
            )}
          </div>
          <p className="text-sm text-studio-muted">
            Thalika keeps one voice anchor across every chapter, masters one PCM WAV, and adds chapter navigation without duplicating audio.
          </p>
          <ol className="grid gap-2 text-sm text-studio-muted sm:grid-cols-3">
            {[
              ["1", "Structure", "Add chapter headings or keep one continuous chapter."],
              ["2", "Voice", "Choose a saved profile or upload a reference, then approve pronunciation."],
              ["3", "Generate", "Use Generate Audiobook to create one chapter-aware WAV master."],
            ].map(([number, heading, detail]) => (
              <li key={number} className="studio-soft-chip-bg rounded-2xl border border-white/10 p-3">
                <span className="text-xs font-semibold text-studio-accent">STEP {number}</span>
                <strong className="mt-1 block text-studio-text">{heading}</strong>
                <span className="mt-1 block text-xs leading-5">{detail}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}
