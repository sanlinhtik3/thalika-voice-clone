import { NextResponse } from "next/server";
import { z } from "zod";
import { deleteNpcVoiceAnchor, saveNpcVoiceAnchor } from "@/lib/storage/npc-character-store";

export const runtime = "nodejs";

const anchorSchema = z.object({
  sourceJobId: z.string().regex(/^job_[a-zA-Z0-9_-]+$/),
  referenceText: z.string().trim().min(1).max(50_000),
});

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const parsed = anchorSchema.safeParse(await request.json());
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0]?.message || "Invalid NPC voice anchor." }, { status: 400 });
    }
    return NextResponse.json({ anchor: await saveNpcVoiceAnchor({ characterId: id, ...parsed.data }) });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not lock the NPC voice." }, { status: 400 });
  }
}

export async function DELETE(_: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    return NextResponse.json({ ok: true, deleted: await deleteNpcVoiceAnchor(id) });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not reset the NPC voice." }, { status: 400 });
  }
}
