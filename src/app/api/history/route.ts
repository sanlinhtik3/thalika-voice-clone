import { NextResponse } from "next/server";
import { reconcileJob, resumableFrom } from "@/lib/services/generation-service";
import { flaggedSegmentCount } from "@/lib/services/segment-regeneration";
import { listJobs } from "@/lib/storage/job-store";

export const runtime = "nodejs";

export async function GET() {
  const jobs = await Promise.all(
    (await listJobs(20)).map(async (listed) => {
      const job = await reconcileJob(listed);
      return {
        ...job,
        resumable: (await resumableFrom(job)) ?? null,
        flaggedSegments: job.status === "completed" ? await flaggedSegmentCount(job.audioFile) : 0
      };
    })
  );
  return NextResponse.json({ jobs });
}
