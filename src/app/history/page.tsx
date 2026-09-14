"use client";

import { useCallback, useEffect, useState } from "react";
import { HistoryPanel } from "@/components/HistoryPanel";
import { StudioPageShell } from "@/components/StudioPageShell";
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
  review?: ListeningReview;
  productionMode?: ProductionMode;
  audiobookManifestFile?: string;
  audiobookChapters?: AudiobookChapterMarker[];
}

export default function HistoryPage() {
  const [jobs, setJobs] = useState<HistoryJob[]>([]);
  const [deletingJobId, setDeletingJobId] = useState<string | undefined>();
  const [cancellingJobId, setCancellingJobId] = useState<string | undefined>();
  const [resumingJobId, setResumingJobId] = useState<string | undefined>();

  const loadHistory = useCallback(async () => {
    const response = await fetch("/api/history", { cache: "no-store" });
    if (!response.ok) return;
    const data = (await response.json()) as { jobs: HistoryJob[] };
    setJobs(data.jobs);
  }, []);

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
          {jobs.length} recent
        </span>
      }
    >
      <HistoryPanel
        jobs={jobs}
        deletingJobId={deletingJobId}
        cancellingJobId={cancellingJobId}
        resumingJobId={resumingJobId}
        onDelete={deleteHistoryJob}
        onCancel={cancelHistoryJob}
        onResume={resumeHistoryJob}
        onReviewSaved={() => void loadHistory()}
      />
    </StudioPageShell>
  );
}
