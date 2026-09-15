"use client";

import { useCallback, useEffect, useState } from "react";
import { HistoryPanel } from "@/components/HistoryPanel";
import { StudioPageShell } from "@/components/StudioPageShell";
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
  storageBytes?: number;
  review?: ListeningReview;
  productionMode?: ProductionMode;
  audiobookManifestFile?: string;
  audiobookChapters?: AudiobookChapterMarker[];
}

const PAGE_SIZE = 20;

export default function HistoryPage() {
  const [jobs, setJobs] = useState<HistoryJob[]>([]);
  // History used to fetch a fixed 20: with 77 jobs on disk, 57 of them (and their audio) could be
  // neither seen nor deleted. Now it pages, and says how many there are and what they cost on disk.
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [total, setTotal] = useState(0);
  const [totalBytes, setTotalBytes] = useState(0);
  const [selectedJobIds, setSelectedJobIds] = useState<Set<string>>(new Set());
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [deletingJobId, setDeletingJobId] = useState<string | undefined>();
  const [cancellingJobId, setCancellingJobId] = useState<string | undefined>();
  const [resumingJobId, setResumingJobId] = useState<string | undefined>();

  const loadHistory = useCallback(async () => {
    const response = await fetch(`/api/history?limit=${limit}`, { cache: "no-store" });
    if (!response.ok) return;
    const data = (await response.json()) as { jobs: HistoryJob[]; total: number; totalBytes: number };
    setJobs(data.jobs);
    setTotal(data.total);
    setTotalBytes(data.totalBytes);
    // Forget selections for jobs that are gone (deleted elsewhere, or paged out).
    setSelectedJobIds((current) => {
      const present = new Set(data.jobs.map((job) => job.id));
      const next = new Set([...current].filter((id) => present.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [limit]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const hasGeneratingJob = jobs.some((job) => job.status === "generating");

  useEffect(() => {
    if (!hasGeneratingJob) return;
    let timer: number | undefined;
    const stopPolling = () => {
      if (timer !== undefined) window.clearInterval(timer);
      timer = undefined;
    };
    const syncPolling = () => {
      stopPolling();
      if (document.visibilityState === "hidden") return;
      void loadHistory();
      timer = window.setInterval(() => void loadHistory(), 2000);
    };

    syncPolling();
    document.addEventListener("visibilitychange", syncPolling);
    return () => {
      stopPolling();
      document.removeEventListener("visibilitychange", syncPolling);
    };
  }, [hasGeneratingJob, loadHistory]);

  async function deleteHistoryJob(job: HistoryJob) {
    const shouldDelete = window.confirm(
      `Delete this history item${job.audioFile ? ` and audio file ${job.audioFile}` : ""}? The original saved script will be kept.`
    );
    if (!shouldDelete) return;

    setDeletingJobId(job.id);
    try {
      const response = await fetch(`/api/history/${encodeURIComponent(job.id)}`, {
        method: "DELETE"
      });
      const data = await response.json();
      if (!response.ok || !data.ok) {
        throw new Error(data.error || "Could not delete history item");
      }
      await loadHistory();
    } catch (error) {
      window.alert(error instanceof Error ? error.message : "Could not delete history item");
    } finally {
      setDeletingJobId(undefined);
    }
  }

  function toggleSelected(job: HistoryJob) {
    setSelectedJobIds((current) => {
      const next = new Set(current);
      if (next.has(job.id)) next.delete(job.id);
      else next.add(job.id);
      return next;
    });
  }

  const selectableJobs = jobs.filter((job) => job.status !== "generating");
  const selectedBytes = jobs
    .filter((job) => selectedJobIds.has(job.id))
    .reduce((sum, job) => sum + (job.storageBytes || 0), 0);

  async function deleteSelectedJobs() {
    const count = selectedJobIds.size;
    if (!count) return;
    const shouldDelete = window.confirm(
      `Delete ${count} history item${count === 1 ? "" : "s"} and their audio (${formatBytes(selectedBytes)})? The saved scripts are kept.`
    );
    if (!shouldDelete) return;
    setBulkDeleting(true);
    try {
      const response = await fetch("/api/history", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobIds: [...selectedJobIds] })
      });
      const data = await response.json();
      if (!response.ok && response.status !== 207) throw new Error(data.error || "Could not delete the selected items");
      if (data.failed?.length) window.alert(`${data.failed.length} item(s) could not be deleted.`);
      setSelectedJobIds(new Set());
      await loadHistory();
    } catch (error) {
      window.alert(error instanceof Error ? error.message : "Could not delete the selected items");
    } finally {
      setBulkDeleting(false);
    }
  }

  async function resumeHistoryJob(job: HistoryJob) {
    setResumingJobId(job.id);
    try {
      const response = await fetch(`/api/history/${encodeURIComponent(job.id)}/resume`, { method: "POST" });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "Could not resume this job");
      await loadHistory();
    } catch (error) {
      window.alert(error instanceof Error ? error.message : "Could not resume this job");
    } finally {
      setResumingJobId(undefined);
    }
  }

  async function cancelHistoryJob(job: HistoryJob) {
    if (!window.confirm("Stop this generation? Any segments already rendered are discarded.")) return;
    setCancellingJobId(job.id);
    try {
      const response = await fetch(`/api/history/${encodeURIComponent(job.id)}/cancel`, { method: "POST" });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "Could not stop this generation");
      await loadHistory();
    } catch (error) {
      window.alert(error instanceof Error ? error.message : "Could not stop this generation");
    } finally {
      setCancellingJobId(undefined);
    }
  }

  return (
    <StudioPageShell
      activeTab="history"
      badge="Local Markdown history"
      title="History"
      description="Review generated voice files, open saved audio, or delete old jobs from local storage."
      aside={
        <span className="studio-card-bg justify-self-start rounded-full border border-white/10 px-4 py-2 text-sm font-medium text-studio-text lg:justify-self-end">
          {jobs.length < total ? `${jobs.length} of ${total}` : `${total}`} jobs · {formatBytes(totalBytes)}
        </span>
      }
    >
      {selectableJobs.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
          <button
            type="button"
            onClick={() =>
              setSelectedJobIds(
                selectedJobIds.size === selectableJobs.length ? new Set() : new Set(selectableJobs.map((job) => job.id))
              )
            }
            className="studio-soft-chip-bg rounded-full border border-white/10 px-3 py-1.5 text-xs font-semibold text-studio-text"
          >
            {selectedJobIds.size === selectableJobs.length ? "Clear selection" : `Select all ${selectableJobs.length} shown`}
          </button>
          {selectedJobIds.size > 0 && (
            <button
              type="button"
              onClick={() => void deleteSelectedJobs()}
              disabled={bulkDeleting}
              className="inline-flex items-center gap-1 rounded-full border border-red-300/60 px-3 py-1.5 text-xs font-semibold text-red-600 transition hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {bulkDeleting
                ? "Deleting..."
                : `Delete ${selectedJobIds.size} selected · frees ${formatBytes(selectedBytes)}`}
            </button>
          )}
        </div>
      )}
      <HistoryPanel
        jobs={jobs}
        selectedJobIds={selectedJobIds}
        onToggleSelected={toggleSelected}
        deletingJobId={deletingJobId}
        cancellingJobId={cancellingJobId}
        resumingJobId={resumingJobId}
        onDelete={deleteHistoryJob}
        onCancel={cancelHistoryJob}
        onResume={resumeHistoryJob}
        onReviewSaved={() => void loadHistory()}
      />
      {jobs.length < total && (
        <button
          type="button"
          onClick={() => setLimit((current) => current + PAGE_SIZE)}
          className="studio-soft-chip-bg mt-4 w-full rounded-2xl border border-white/10 px-4 py-3 text-sm font-semibold text-studio-text"
        >
          Show {Math.min(PAGE_SIZE, total - jobs.length)} more · {total - jobs.length} older job{total - jobs.length === 1 ? "" : "s"} not shown
        </button>
      )}
    </StudioPageShell>
  );
}
