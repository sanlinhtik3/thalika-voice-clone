import { NextResponse } from "next/server";
import { listJobSegments } from "@/lib/services/segment-regeneration";

export const runtime = "nodejs";

export async function GET(_request: Request, context: { params: Promise<{ jobId: string }> }) {
  const { jobId } = await context.params;
  const segments = await listJobSegments(jobId);
  if (!segments) {
    return NextResponse.json(
      { available: false, reason: "No per-segment takes were stored for this generation." },
      { status: 404 }
    );
  }
  return NextResponse.json({ available: true, ...segments });
}
