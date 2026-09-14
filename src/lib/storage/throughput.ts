import fs from "node:fs/promises";
import path from "node:path";
import { logsDir } from "../file-utils";

// How fast THIS computer renders speech, measured from its own generation log: wall-clock seconds
// spent per second of audio produced (the real-time factor). It differs by an order of magnitude
// between machines - ~3.5x measured on an Apple-silicon MPS build, ~0.3x on a desktop GPU - so no
// hard-coded constant can give an honest time estimate.
const TAIL_BYTES = 512 * 1024;
const RECENT_CHUNKS = 60;

interface LogEvent {
  timestamp?: string;
  event?: string;
  jobId?: string;
  chunk?: number;
  seconds?: string;
}

function median(values: number[]) {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function realTimeFactorFromLog(content: string) {
  const started = new Map<string, number>();
  const factors: number[] = [];
  for (const line of content.split("\n")) {
    let event: LogEvent;
    try {
      event = JSON.parse(line) as LogEvent;
    } catch {
      continue; // the tail usually starts mid-line
    }
    if (!event.jobId || !event.chunk || !event.timestamp) continue;
    const key = `${event.jobId}#${event.chunk}`;
    const at = Date.parse(event.timestamp);
    if (event.event === "chunk_started") started.set(key, at);
    if (event.event === "chunk_completed" && started.has(key)) {
      const audioSeconds = Number(event.seconds);
      const wallSeconds = (at - started.get(key)!) / 1000;
      // Includes consistency retries on purpose: they are part of what the user waits for.
      if (audioSeconds > 0.5 && wallSeconds > 0) factors.push(wallSeconds / audioSeconds);
    }
  }
  const recent = factors.slice(-RECENT_CHUNKS);
  return { realTimeFactor: recent.length ? median(recent) : null, samples: recent.length };
}

export async function measureRealTimeFactor() {
  try {
    const file = path.join(logsDir, "generation.log");
    const handle = await fs.open(file, "r");
    try {
      const { size } = await handle.stat();
      const length = Math.min(size, TAIL_BYTES);
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, size - length);
      return realTimeFactorFromLog(buffer.toString("utf8"));
    } finally {
      await handle.close();
    }
  } catch {
    return { realTimeFactor: null, samples: 0 };
  }
}
