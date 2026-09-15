"use client";

import { BookOpenText, CheckCircle2, Clock3, Download, ExternalLink, Gamepad2, Layers, Pause, Play, RefreshCw, Save, Square, Star, Trash2, Volume2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatBytes } from "@/lib/format-bytes";
import type { AudiobookChapterMarker, ListeningReview, ProductionMode } from "@/lib/types";

interface HistoryJob {
  id: string;
  title: string;
  provider: string;
  emotion: string;
  format: string;
  createdAt: string;
  audioFile?: string;
  rawAudioFile?: string;
  status: string;
  completedChunks?: number;
  totalChunks?: number;
  progressMessage?: string;
  resumable?: { completedChunks: number; totalChunks: number } | null;
  flaggedSegments?: number;
  storageBytes?: number;
  review?: ListeningReview;
  productionMode?: ProductionMode;
  audiobookManifestFile?: string;
  audiobookChapters?: AudiobookChapterMarker[];
}

interface HistoryPanelProps {
  jobs: HistoryJob[];
  deletingJobId?: string;
  cancellingJobId?: string;
  resumingJobId?: string;
  selectedJobIds?: Set<string>;
  onToggleSelected?: (job: HistoryJob) => void;
  onDelete: (job: HistoryJob) => void;
  onCancel?: (job: HistoryJob) => void;
  onResume?: (job: HistoryJob) => void;
  onReviewSaved?: () => void;
}

function formatTime(seconds: number) {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
  const minutes = Math.floor(seconds / 60);
  const remainder = Math.floor(seconds % 60)
    .toString()
    .padStart(2, "0");
  return `${minutes}:${remainder}`;
}

function HistoryAudioPlayer({
  filename,
  label = "Voice over",
  chapters,
  version = 0,
}: {
  filename: string;
  label?: string;
  chapters?: AudiobookChapterMarker[];
  /** Bumped after a segment redo rewrites this file in place, so the element reloads it. */
  version?: number;
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(1);
  const audioUrl = version > 0 ? `/api/audio/${filename}?v=${version}` : `/api/audio/${filename}`;
  const progress = duration > 0 ? (currentTime / duration) * 100 : 0;
  const activeChapter = useMemo(() => {
    if (!chapters?.length) return undefined;
    return [...chapters].reverse().find((chapter) => currentTime >= chapter.startSeconds) || chapters[0];
  }, [chapters, currentTime]);

  async function togglePlayback() {
    const audio = audioRef.current;
    if (!audio) return;

    if (audio.paused) {
      try {
        await audio.play();
        setIsPlaying(true);
      } catch {
        // play() rejects on autoplay policy or a missing/404 file; keep the button in sync.
        setIsPlaying(false);
      }
    } else {
      audio.pause();
      setIsPlaying(false);
    }
  }

  function seek(value: number) {
    const audio = audioRef.current;
    if (!audio || duration <= 0) return;
    const nextTime = (value / 100) * duration;
    audio.currentTime = nextTime;
    setCurrentTime(nextTime);
  }

  function changePlaybackRate(value: number) {
    const audio = audioRef.current;
    if (audio) audio.playbackRate = value;
    setPlaybackRate(value);
  }

  function seekToChapter(index: number) {
    const chapter = chapters?.find((item) => item.index === index);
    const audio = audioRef.current;
    if (!chapter || !audio) return;
    audio.currentTime = chapter.startSeconds;
    setCurrentTime(chapter.startSeconds);
  }

  return (
    <div className="studio-control-bg rounded-[1.6rem] border border-white/10 p-3">
      <audio
        ref={audioRef}
        preload="metadata"
        src={audioUrl}
        onLoadedMetadata={(event) => setDuration(event.currentTarget.duration)}
        onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
        onEnded={() => setIsPlaying(false)}
      />

      <div className="grid gap-3">
        <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={togglePlayback}
          className="grid h-10 w-10 shrink-0 place-items-center rounded-[1.2rem] bg-studio-accent text-white transition hover:bg-emerald-700"
          aria-label={isPlaying ? "Pause audio" : "Play audio"}
        >
          {isPlaying ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}
        </button>

        <div className="min-w-0 flex-1">
          <div className="mb-1 flex items-center justify-between gap-3 text-xs text-studio-muted">
            <span className="inline-flex min-w-0 items-center gap-2 text-studio-accent">
              <Volume2 size={14} className="shrink-0" />
              <span>{label}</span>
            </span>
            <span className="shrink-0 tabular-nums">
              {formatTime(currentTime)} / {formatTime(duration)}
            </span>
          </div>
          <input
            type="range"
            min="0"
            max="100"
            value={progress}
            onChange={(event) => seek(Number(event.target.value))}
            className="h-2 w-full accent-studio-accent"
            aria-label={`Seek ${filename}`}
          />
        </div>
      </div>

        {chapters && chapters.length > 0 && (
          <label className="studio-soft-chip-bg flex min-w-0 items-center gap-2 rounded-2xl border border-white/10 px-3 py-2 text-xs text-studio-muted sm:ml-[52px]">
            <BookOpenText size={14} className="shrink-0 text-studio-accent" />
            <span className="shrink-0 font-semibold text-studio-text">Chapter</span>
            <select
              value={activeChapter?.index ?? chapters[0].index}
              onChange={(event) => seekToChapter(Number(event.target.value))}
              className="min-w-0 flex-1 bg-transparent text-studio-text outline-none"
              aria-label="Jump to audiobook chapter"
            >
              {chapters.map((chapter) => (
                <option key={chapter.index} value={chapter.index}>
                  {chapter.index + 1}. {chapter.title} · {formatTime(chapter.startSeconds)}
                </option>
              ))}
            </select>
          </label>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pl-0 sm:pl-[52px]">
        <div className="studio-soft-chip-bg flex rounded-full border border-white/10 p-1">
          {[0.8, 1, 1.2].map((rate) => (
            <button
              key={rate}
              type="button"
              onClick={() => changePlaybackRate(rate)}
              className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                playbackRate === rate ? "bg-studio-accent text-white" : "text-studio-muted hover:text-studio-text"
              }`}
            >
              {rate.toFixed(1)}x
            </button>
          ))}
        </div>

        <div className="flex gap-2">
          <a
            href={audioUrl}
            download={filename}
            className="studio-soft-chip-bg inline-flex items-center gap-2 rounded-full border border-white/10 px-3 py-2 text-xs font-semibold text-studio-text transition hover:border-studio-accent"
          >
            <Download size={14} />
            Download
          </a>
          <a
            href={audioUrl}
            target="_blank"
            rel="noreferrer"
            className="studio-soft-chip-bg inline-flex items-center gap-2 rounded-full border border-white/10 px-3 py-2 text-xs font-semibold text-studio-text transition hover:border-studio-accent"
          >
            <ExternalLink size={14} />
            Open
          </a>
        </div>
      </div>
      </div>
    </div>
  );
}

interface JobSegment {
  index: number;
  text: string;
  durationSeconds: number;
  regeneratedCount: number;
  flags: string[];
  audioUrl: string;
}

/**
 * Per-segment audition and redo. Before this, one bad segment out of twenty meant regenerating the
 * whole script; now a single chunk can be re-rendered with a fresh seed and the master is rebuilt
 * around it. Loaded lazily - most history rows are never opened.
 */
function SegmentEditor({
  jobId,
  flaggedCount = 0,
  onMasterRebuilt,
}: {
  jobId: string;
  /** Segments the consistency check still flags; they are listed first and marked. */
  flaggedCount?: number;
  onMasterRebuilt: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [segments, setSegments] = useState<JobSegment[]>();
  const [unavailable, setUnavailable] = useState("");
  const [busyIndex, setBusyIndex] = useState<number>();
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const response = await fetch(`/api/history/${encodeURIComponent(jobId)}/segments`, { cache: "no-store" });
      const data = await response.json();
      if (!response.ok || !data.available) {
        setUnavailable(data.reason || "Per-segment takes are not available for this generation.");
        return;
      }
      setUnavailable("");
      setSegments(data.segments as JobSegment[]);
    } catch {
      setUnavailable("Could not load the segments for this generation.");
    }
  }, [jobId]);

  useEffect(() => {
    if (open && !segments && !unavailable) void load();
  }, [open, segments, unavailable, load]);

  async function redo(index: number) {
    setBusyIndex(index);
    setError("");
    try {
      const response = await fetch(`/api/history/${encodeURIComponent(jobId)}/segments/${index}`, { method: "POST" });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "Could not redo this segment");
      await load();
      onMasterRebuilt();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not redo this segment");
    } finally {
      setBusyIndex(undefined);
    }
  }

  return (
    <div className="grid gap-2">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className={`inline-flex w-fit items-center gap-2 rounded-full border px-3 py-1 text-xs font-semibold ${
          flaggedCount > 0
            ? "border-amber-300/70 bg-amber-50 text-amber-800"
            : "studio-soft-chip-bg border-white/10 text-studio-text"
        }`}
      >
        <Layers size={13} />
        {open ? "Hide segments" : flaggedCount > 0 ? `Segments · ${flaggedCount} may sound different` : "Segments"}
      </button>
      {open && unavailable && <p className="text-xs leading-5 text-studio-muted">{unavailable}</p>}
      {open && error && <p className="text-xs leading-5 text-red-600">{error}</p>}
      {open && segments?.length === 0 && <p className="text-xs text-studio-muted">No stored segments.</p>}
      {open &&
        segments?.map((segment) => (
          <div
            key={segment.index}
            className={`studio-control-bg grid gap-2 rounded-2xl border p-3 ${
              segment.flags.length ? "border-amber-300/70" : "border-white/10"
            }`}
          >
            {segment.flags.length > 0 && (
              <p className="text-[11px] font-semibold leading-4 text-amber-800">
                May sound different from the rest: {segment.flags.join(", ")}. Listen, then Redo if it does.
              </p>
            )}
            <div className="flex items-start justify-between gap-3">
              <p className="text-xs leading-5 text-studio-text">
                <span className="font-semibold">{segment.index + 1}.</span> {segment.text}
              </p>
              <span className="shrink-0 text-[11px] tabular-nums text-studio-muted">
                {formatTime(segment.durationSeconds)}
                {segment.regeneratedCount > 0 ? ` · redo ×${segment.regeneratedCount}` : ""}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <audio controls preload="none" className="h-8 min-w-0 flex-1" src={`${segment.audioUrl}?v=${segment.regeneratedCount}`} />
              <button
                type="button"
                onClick={() => void redo(segment.index)}
                disabled={busyIndex !== undefined}
                className="inline-flex shrink-0 items-center gap-1 rounded-full border border-studio-border px-2 py-1 text-xs font-semibold text-studio-text disabled:cursor-not-allowed disabled:opacity-50"
              >
                <RefreshCw size={13} className={busyIndex === segment.index ? "animate-spin" : ""} />
                {busyIndex === segment.index ? "Redoing" : "Redo"}
              </button>
            </div>
          </div>
        ))}
    </div>
  );
}

export function HistoryPanel({ jobs, deletingJobId, cancellingJobId, resumingJobId, selectedJobIds, onToggleSelected, onDelete, onCancel, onResume, onReviewSaved }: HistoryPanelProps) {
  const [reviewJob, setReviewJob] = useState<HistoryJob | undefined>();
  const [review, setReview] = useState({ speakerSimilarity: 4, burmesePronunciation: 4, naturalness: 4, noise: 4, approval: "review_needed" as "approved" | "review_needed", notes: "" });
  const [reviewError, setReviewError] = useState("");
  // Bumped per job when a segment redo rewrites its master, so the player reloads the new file.
  const [masterVersions, setMasterVersions] = useState<Record<string, number>>({});

  function openReview(job: HistoryJob) {
    setReviewJob(job);
    setReviewError("");
    setReview(job.review ? { speakerSimilarity: job.review.speakerSimilarity, burmesePronunciation: job.review.burmesePronunciation, naturalness: job.review.naturalness, noise: job.review.noise, approval: job.review.approval, notes: job.review.notes || "" } : { speakerSimilarity: 4, burmesePronunciation: 4, naturalness: 4, noise: 4, approval: "review_needed", notes: "" });
  }

  async function saveReview() {
    if (!reviewJob) return;
    const response = await fetch(`/api/history/${encodeURIComponent(reviewJob.id)}/review`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(review)
    });
    const data = await response.json();
    if (!response.ok) {
      setReviewError(data.error || "Could not save listening QA.");
      return;
    }
    setReviewJob(undefined);
    onReviewSaved?.();
  }

  return (
    <section className="studio-card-bg rounded-[2.2rem] border border-white/10 p-5">
      <div className="mb-4 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="grid h-10 w-10 place-items-center rounded-2xl bg-studio-accent/10 text-studio-accent">
            <Clock3 size={19} />
          </div>
          <h2 className="text-lg font-semibold text-studio-text">History</h2>
        </div>
        <span className="studio-soft-chip-bg rounded-full border border-white/10 px-3 py-1 text-sm text-studio-muted">{jobs.length} recent</span>
      </div>
      <div className="grid gap-3">
        {jobs.length === 0 && <p className="text-sm text-studio-muted">Generated jobs will appear here.</p>}
        {jobs.map((job) => (
          <article key={job.id} className="studio-nested-card-bg grid gap-4 rounded-[1.85rem] border border-white/10 p-4 lg:grid-cols-[minmax(220px,0.36fr)_minmax(0,0.64fr)] lg:items-center">
            <div className="grid gap-3">
              <div className="flex min-w-0 items-start gap-3">
                {onToggleSelected && (
                  <input
                    type="checkbox"
                    checked={selectedJobIds?.has(job.id) ?? false}
                    onChange={() => onToggleSelected(job)}
                    disabled={job.status === "generating"}
                    aria-label={`Select ${job.title}`}
                    className="mt-1 h-4 w-4 shrink-0 accent-studio-accent disabled:opacity-40"
                  />
                )}
                <div className="min-w-0">
                  <h3 className="font-semibold text-studio-text">{job.title}</h3>
                  <p className="mt-1 text-xs text-studio-muted">
                    {job.createdAt}
                    {job.storageBytes ? ` · ${formatBytes(job.storageBytes)}` : ""}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap gap-2 text-xs text-studio-muted">
                <span className="studio-soft-chip-bg rounded-full border border-white/10 px-2 py-1">{job.provider}</span>
                <span className="studio-soft-chip-bg rounded-full border border-white/10 px-2 py-1">{job.emotion}</span>
                <span className="studio-soft-chip-bg rounded-full border border-white/10 px-2 py-1">{job.format}</span>
                {job.productionMode === "audiobook" && (
                  <span className="studio-soft-chip-bg inline-flex items-center gap-1 rounded-full border border-white/10 px-2 py-1">
                    <BookOpenText size={12} /> Audiobook · {job.audiobookChapters?.length || 0} chapters
                  </span>
                )}
                {job.productionMode === "game_npc" && (
                  <span className="studio-soft-chip-bg inline-flex items-center gap-1 rounded-full border border-white/10 px-2 py-1">
                    <Gamepad2 size={12} /> Game NPC
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <span className="rounded-full border border-studio-border px-2 py-1 text-xs text-studio-muted">
                  {job.status}
                  {job.status === "generating" && job.totalChunks ? ` ${job.completedChunks || 0}/${job.totalChunks}` : ""}
                </span>
                <span className={`rounded-full border px-2 py-1 text-xs ${job.review?.approval === "approved" ? "border-emerald-300 text-emerald-700" : "border-amber-300 text-amber-700"}`}>
                  {job.review ? `${job.review.overallScore}/100 ${job.review.approval === "approved" ? "approved" : "review needed"}` : "review needed"}
                </span>
                {job.audioFile && (
                  <button type="button" onClick={() => openReview(job)} className="inline-flex items-center gap-1 rounded-full border border-studio-border px-2 py-1 text-xs font-semibold text-studio-text">
                    <Star size={13} /> Review
                  </button>
                )}
                {job.resumable && onResume && job.status !== "generating" && (
                  <button
                    type="button"
                    onClick={() => onResume(job)}
                    disabled={resumingJobId === job.id}
                    className="inline-flex items-center gap-1 rounded-full border border-studio-accent/60 px-2 py-1 text-xs font-semibold text-emerald-800 transition hover:bg-emerald-50 disabled:cursor-not-allowed disabled:opacity-50"
                    aria-label={`Resume ${job.title} from segment ${job.resumable.completedChunks + 1}`}
                    title={`${job.resumable.completedChunks} of ${job.resumable.totalChunks} segments are already done and will be kept`}
                  >
                    <Play size={13} />
                    {resumingJobId === job.id ? "Resuming" : `Resume ${job.resumable.completedChunks}/${job.resumable.totalChunks}`}
                  </button>
                )}
                {job.status === "generating" && onCancel && (
                  <button
                    type="button"
                    onClick={() => onCancel(job)}
                    disabled={cancellingJobId === job.id}
                    className="inline-flex items-center gap-1 rounded-full border border-amber-300/60 px-2 py-1 text-xs font-semibold text-amber-700 transition hover:border-amber-400 hover:bg-amber-50 disabled:cursor-not-allowed disabled:opacity-50"
                    aria-label={`Stop generating ${job.title}`}
                  >
                    <Square size={13} />
                    {cancellingJobId === job.id ? "Stopping" : "Stop"}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onDelete(job)}
                  disabled={deletingJobId === job.id}
                  className="inline-flex items-center gap-1 rounded-full border border-red-300/50 px-2 py-1 text-xs font-semibold text-red-600 transition hover:border-red-400 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50"
                  aria-label={`Delete ${job.title}`}
                >
                  <Trash2 size={13} />
                  {deletingJobId === job.id ? "Deleting" : "Delete"}
                </button>
              </div>
              {job.status === "generating" && job.progressMessage && <p className="text-xs text-studio-muted">{job.progressMessage}</p>}
            </div>
            {job.audioFile && (
              <div className="flex flex-col gap-2">
                {job.rawAudioFile && <p className="text-xs font-medium text-studio-muted">Mastered</p>}
                <HistoryAudioPlayer
                  filename={job.audioFile}
                  label={job.productionMode === "audiobook" ? "Audiobook master" : job.productionMode === "game_npc" ? "NPC dialogue" : "Voice over"}
                  chapters={job.productionMode === "audiobook" ? job.audiobookChapters : undefined}
                  version={masterVersions[job.id] || 0}
                />
                <SegmentEditor
                  jobId={job.id}
                  flaggedCount={job.flaggedSegments || 0}
                  onMasterRebuilt={() => {
                    setMasterVersions((current) => ({ ...current, [job.id]: (current[job.id] || 0) + 1 }));
                    // The redo cleared the review and may have moved chapter markers; reload the row.
                    onReviewSaved?.();
                  }}
                />
                {job.rawAudioFile && (
                  <>
                    <p className="text-xs font-medium text-studio-muted">Raw (un-mastered) — A/B</p>
                    <HistoryAudioPlayer filename={job.rawAudioFile} />
                  </>
                )}
              </div>
            )}
          </article>
        ))}
      </div>
      {reviewJob && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/30 px-4 backdrop-blur-sm">
          <section role="dialog" aria-modal="true" className="studio-card-bg w-full max-w-lg rounded-[2rem] border border-white/10 p-5 shadow-2xl">
            <div className="mb-4 flex items-start justify-between gap-3">
              <div><h2 className="text-lg font-semibold text-studio-text">Listening QA</h2><p className="text-sm text-studio-muted">Score the generated voice after listening.</p></div>
              <button type="button" onClick={() => setReviewJob(undefined)} aria-label="Close listening QA" className="grid h-9 w-9 place-items-center rounded-xl border border-white/10 text-studio-muted"><X size={16} /></button>
            </div>
            <div className="grid gap-3">
              {([
                ["speakerSimilarity", "Speaker similarity"],
                ["burmesePronunciation", "Burmese pronunciation"],
                ["naturalness", "Naturalness"],
                ["noise", "Clean audio"]
              ] as const).map(([key, label]) => (
                <label key={key} className="grid gap-2 text-sm font-medium text-studio-muted">
                  <span className="flex justify-between"><span>{label}</span><strong className="text-studio-text">{review[key]}/5</strong></span>
                  <input type="range" min="1" max="5" step="1" value={review[key]} onChange={(event) => setReview((value) => ({ ...value, [key]: Number(event.target.value) }))} className="accent-studio-accent" />
                </label>
              ))}
              <label className="studio-control-bg flex items-center justify-between rounded-2xl border border-white/10 px-3 py-3 text-sm text-studio-muted">
                <span className="inline-flex items-center gap-2"><CheckCircle2 size={15} /> Approve for production</span>
                <input type="checkbox" checked={review.approval === "approved"} onChange={(event) => setReview((value) => ({ ...value, approval: event.target.checked ? "approved" : "review_needed" }))} className="h-4 w-4 accent-studio-accent" />
              </label>
              <textarea value={review.notes} onChange={(event) => setReview((value) => ({ ...value, notes: event.target.value }))} maxLength={1000} placeholder="Optional notes..." className="studio-control-bg min-h-20 rounded-2xl border border-white/10 px-3 py-3 text-sm text-studio-text" />
              {reviewError && <p className="text-sm text-red-600">{reviewError}</p>}
              <button type="button" onClick={() => void saveReview()} className="inline-flex items-center justify-center gap-2 rounded-2xl bg-studio-accent px-4 py-3 text-sm font-semibold text-white"><Save size={15} /> Save Listening QA</button>
            </div>
          </section>
        </div>
      )}
    </section>
  );
}
