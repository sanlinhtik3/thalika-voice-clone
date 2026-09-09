import { NextResponse } from "next/server";
import { z } from "zod";
import { createNpcCharacter, listNpcCharacters } from "@/lib/storage/npc-character-store";

export const runtime = "nodejs";

const characterSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().min(1).max(160),
  voicePrompt: z.string().trim().min(20).max(1000),
  defaultEmotion: z.enum(["neutral", "calm", "energetic", "dramatic"]),
  defaultPace: z.number().min(0.8).max(1.2),
  inferenceTimesteps: z.number().int().min(4).max(30),
});

export async function GET() {
  return NextResponse.json({ characters: await listNpcCharacters() });
}

export async function POST(request: Request) {
  try {
    const parsed = characterSchema.safeParse(await request.json());
    if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message || "Invalid character" }, { status: 400 });
    return NextResponse.json({ character: await createNpcCharacter(parsed.data) }, { status: 201 });
  } catch {
    return NextResponse.json({ error: "Could not save the NPC character." }, { status: 500 });
  }
}
