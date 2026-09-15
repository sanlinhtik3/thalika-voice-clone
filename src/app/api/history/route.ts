import { NextResponse } from "next/server";
import { z } from "zod";
import { cancelGeneration } from "@/lib/services/generation-control";
import { reconcileJob, resumableFrom } from "@/lib/services/generation-service";
import { flaggedSegmentCount } from "@/lib/services/segment-regeneration";
import { deleteJob, jobStorageBytes, listJobs } from "@/lib/storage/job-store";

export const runtime = "nodejs";

const DEFAULT_PAGE = 20;
const MAX_PAGE = 500;

// GET /api/history?limit=N - the newest N jobs, with the total job count and the disk they use.
export async function GET(request: Request) {
  const requested = Number(new URL(request.url).searchParams.get("limit"));
  const limit = Number.isInteger(requested) && requested > 0 ? Math.min(requested, MAX_PAGE) : DEFAULT_PAGE;
  const { jobs: page, total, all } = await listJobs(limit);

  const jobs = await Promise.all(
    page.map(async (listed) => {
      const job = await reconcileJob(listed);
      return {
        ...job,
        resumable: (await resumableFrom(job)) ?? null,
        flaggedSegments: job.status === "completed" ? await flaggedSegmentCount(job.audioFile) : 0,
        storageBytes: await jobStorageBytes(job)
      };
    })
  );
  // Disk used by ALL jobs, not just this page, so the header can say what history costs in total.
  const sizes = await Promise.all(all.map(jobStorageBytes));
  const totalBytes = sizes.reduce((sum, size) => sum + size, 0);
  return NextResponse.json({ jobs, total, totalBytes });
}

const bulkDeleteSchema = z.object({
  jobIds: z.array(z.string().regex(/^job_[a-zA-Z0-9_-]+$/)).min(1).max(MAX_PAGE)
});

// DELETE /api/history {jobIds} - remove several jobs and every file they own, in one request.
export async function DELETE(request: Request) {
  const parsed = bulkDeleteSchema.safeParse(await request.json().catch(() => undefined));
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: "Send the job ids to delete as {\"jobIds\": [...]}" }, { status: 400 });
  }
  let deleted = 0;
  const failed: string[] = [];
  for (const jobId of parsed.data.jobIds) {
    try {
      // Same order as the single delete: stop a running loop first so it cannot recreate the record.
      cancelGeneration(jobId);
      await deleteJob(jobId);
      deleted += 1;
    } catch {
      failed.push(jobId);
    }
  }
  return NextResponse.json({ ok: failed.length === 0, deleted, failed }, { status: failed.length ? 207 : 200 });
}
