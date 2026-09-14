import { NextResponse } from "next/server";
import { reconcileJob } from "@/lib/services/generation-service";
import { listJobs } from "@/lib/storage/job-store";

export const runtime = "nodejs";

export async function GET() {
  const jobs = await Promise.all((await listJobs(20)).map(reconcileJob));
  return NextResponse.json({ jobs });
}
