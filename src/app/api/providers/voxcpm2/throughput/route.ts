import { NextResponse } from "next/server";
import { measureRealTimeFactor } from "@/lib/storage/throughput";

export const runtime = "nodejs";

export async function GET() {
  return NextResponse.json(await measureRealTimeFactor());
}
