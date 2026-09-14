import { NextResponse } from "next/server";
import { ResumeError, resumeVoiceGeneration } from "@/lib/services/generation-service";

export const runtime = "nodejs";

export async function POST(_request: Request, context: { params: Promise<{ jobId: string }> }) {
  const { jobId } = await context.params;
  try {
    return NextResponse.json({ ok: true, ...(await resumeVoiceGeneration(jobId)) }, { status: 202 });
  } catch (error) {
    if (error instanceof ResumeError) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 409 });
    }
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Could not resume this job" },
      { status: 500 }
    );
  }
}
