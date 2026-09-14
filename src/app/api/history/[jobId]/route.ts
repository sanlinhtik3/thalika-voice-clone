import { NextResponse } from "next/server";
import { cancelGeneration } from "@/lib/services/generation-control";
import { reconcileJob, resumableFrom } from "@/lib/services/generation-service";
import { flaggedSegmentCount } from "@/lib/services/segment-regeneration";
import { deleteJob, getJob } from "@/lib/storage/job-store";

export const runtime = "nodejs";

export async function GET(_request: Request, context: { params: Promise<{ jobId: string }> }) {
  const { jobId } = await context.params;
  const found = await getJob(jobId);
  if (!found) {
    return NextResponse.json({ error: "History item not found" }, { status: 404 });
  }
  const job = await reconcileJob(found);

  return NextResponse.json({
    jobId: job.id,
    status: job.status,
    completedChunks: job.completedChunks ?? 0,
    totalChunks: job.totalChunks ?? 0,
    progressMessage: job.progressMessage ?? "",
    audioFile: job.audioFile,
    audioUrl: job.audioFile ? `/api/audio/${job.audioFile}` : undefined,
    error: job.error,
    // Set when a failed/stopped job left a checkpoint: how far it got, so the UI can offer Resume.
    resumable: (await resumableFrom(job)) ?? null,
    // Segments that still stand out after the automatic retries - candidates for a one-click Redo.
    flaggedSegments: job.status === "completed" ? await flaggedSegmentCount(job.audioFile) : 0,
    provider: job.provider,
    createdAt: job.createdAt
  });
}

export async function DELETE(_request: Request, context: { params: Promise<{ jobId: string }> }) {
  const { jobId } = await context.params;

  try {
    // Stop the background loop FIRST. Deleting a running job used to leave the loop alive, and its
    // next progress save recreated the record the user had just deleted.
    cancelGeneration(jobId);
    const deleted = await deleteJob(jobId);
    return NextResponse.json({
      ok: true,
      deleted
    });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return NextResponse.json({ ok: false, error: "History item not found" }, { status: 404 });
    }

    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : "Could not delete history item" }, { status: 400 });
  }
}
