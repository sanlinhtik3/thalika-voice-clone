import { NextResponse } from "next/server";
import { readSegmentTake } from "@/lib/services/segment-regeneration";

export const runtime = "nodejs";

// Serves ONE stored take so a segment can be auditioned on its own before deciding to redo it.
export async function GET(_request: Request, context: { params: Promise<{ jobId: string; index: string }> }) {
  const { jobId, index } = await context.params;
  const segmentIndex = Number(index);
  if (!Number.isInteger(segmentIndex) || segmentIndex < 0) {
    return NextResponse.json({ error: "Invalid segment index" }, { status: 400 });
  }

  const bytes = await readSegmentTake(jobId, segmentIndex);
  if (!bytes) return NextResponse.json({ error: "Segment audio not found" }, { status: 404 });

  return new NextResponse(new Uint8Array(bytes), {
    headers: {
      "Content-Type": "audio/wav",
      "Content-Length": String(bytes.length),
      "Cache-Control": "no-store"
    }
  });
}
