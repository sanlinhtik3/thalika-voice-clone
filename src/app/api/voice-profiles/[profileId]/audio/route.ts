import { NextResponse } from "next/server";
import { getVoiceProfile } from "@/lib/storage/voice-profile-store";

export const runtime = "nodejs";

// Lets the studio play back a SAVED profile's reference clip. A freshly uploaded file is played
// straight from its in-memory data URL and never needs this route.
export async function GET(_request: Request, context: { params: Promise<{ profileId: string }> }) {
  const { profileId } = await context.params;

  try {
    const saved = await getVoiceProfile(profileId);
    const base64 = saved.referenceAudio.dataUrl.split(",")[1] || "";
    const bytes = Buffer.from(base64, "base64");
    return new NextResponse(new Uint8Array(bytes), {
      headers: {
        "Content-Type": saved.referenceAudio.mimeType || "audio/wav",
        "Content-Length": String(bytes.length),
        "Cache-Control": "no-store"
      }
    });
  } catch {
    return NextResponse.json({ error: "Voice profile audio not found" }, { status: 404 });
  }
}
