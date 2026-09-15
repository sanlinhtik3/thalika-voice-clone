import { NextResponse } from "next/server";
import { z } from "zod";
import { normalizeBurmeseScript } from "@/lib/burmese-normalizer";
import { MAX_SCRIPT_CHARACTERS } from "@/lib/script-limits";

export const runtime = "nodejs";

const requestSchema = z.object({
  script: z.string().trim().min(10).max(MAX_SCRIPT_CHARACTERS)
});

export async function POST(request: Request) {
  const parsed = requestSchema.safeParse(await request.json().catch(() => undefined));
  if (!parsed.success) return NextResponse.json({ error: "Invalid Burmese normalization request" }, { status: 400 });
  return NextResponse.json(normalizeBurmeseScript(parsed.data.script));
}
