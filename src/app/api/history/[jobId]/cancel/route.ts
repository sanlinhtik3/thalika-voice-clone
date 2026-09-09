import { NextResponse } from "next/server";
import { cancelGeneration } from "@/lib/services/generation-control";
import { getJob } from "@/lib/storage/job-store";

export const runtime = "nodejs";

export async function POST(_request: Request, context: { params: Promise<{ jobId: string }> }) {
  const { jobId } = await context.params;
  const job = await getJob(jobId);
  if (!job) return NextResponse.json({ ok: false, error: "History item not found" }, { status: 404 });

  const cancelled = cancelGeneration(jobId);
  if (cancelled) {
    // The background loop writes the terminal "cancelled" record itself once the abort unwinds.
    return NextResponse.json({ ok: true, cancelled: true, status: "cancelled" });
  }

  // Nothing was running under this id. Either it already finished, or the server restarted and
  // took the loop with it — in which case the record is stranded in "generating" forever.
  if (job.status === "generating") {
    const { saveJob } = await import("@/lib/storage/job-store");
    await saveJob({
      ...job,
      status: "cancelled",
      error: "Cancelled. This job was no longer running (the app restarted while it was in flight).",
      content: "Generation was cancelled before audio output was created."
    });
    return NextResponse.json({ ok: true, cancelled: true, stale: true, status: "cancelled" });
  }

  return NextResponse.json({ ok: true, cancelled: false, status: job.status });
}
