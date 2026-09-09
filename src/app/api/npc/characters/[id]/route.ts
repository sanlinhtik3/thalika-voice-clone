import { NextResponse } from "next/server";
import { deleteNpcCharacter } from "@/lib/storage/npc-character-store";

export const runtime = "nodejs";

export async function DELETE(_: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const deleted = await deleteNpcCharacter(id);
    return deleted ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "Character not found." }, { status: 404 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not delete character." }, { status: 400 });
  }
}
