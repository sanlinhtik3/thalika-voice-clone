import { NextResponse } from "next/server";
import { regenerateSegment, SegmentRegenerationError } from "@/lib/services/segment-regeneration";

export const runtime = "nodejs";

export async function POST(_request: Request, context: { params: Promise<{ jobId: string; index: string }> }) {
  const { jobId, index } = await context.params;
  const segmentIndex = Number(index);
  if (!Number.isInteger(segmentIndex) || segmentIndex < 0) {
    return NextResponse.json({ ok: false, error: "Invalid segment index" }, { status: 400 });
  }

  try {
    return NextResponse.json({ ok: true, ...(await regenerateSegment(jobId, segmentIndex)) });
  } catch (error) {
    if (error instanceof SegmentRegenerationError) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 409 });
    }
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Could not redo this segment" },
      { status: 500 }
    );
  }
}
