import assert from "node:assert/strict";
import test from "node:test";
import { formatDurationEstimate } from "../src/lib/format-duration";
import { realTimeFactorFromLog } from "../src/lib/storage/throughput";

function line(event: string, chunk: number, at: string, seconds?: number) {
  return JSON.stringify({ timestamp: at, event, jobId: "job_x", chunk, ...(seconds ? { seconds: seconds.toFixed(2) } : {}) });
}

test("the real-time factor is the median wall-clock cost per second of audio", () => {
  const log = [
    "truncated half line from the tail read",
    line("chunk_started", 1, "2026-09-14T10:00:00.000Z"),
    line("chunk_completed", 1, "2026-09-14T10:01:30.000Z", 30), // 90s for 30s -> 3x
    line("chunk_started", 2, "2026-09-14T10:01:30.000Z"),
    line("chunk_completed", 2, "2026-09-14T10:03:30.000Z", 30), // 120s for 30s -> 4x
    line("chunk_started", 3, "2026-09-14T10:03:30.000Z"),
    line("chunk_completed", 3, "2026-09-14T10:04:30.000Z", 30), // 60s for 30s -> 2x
  ].join("\n");
  assert.deepEqual(realTimeFactorFromLog(log), { realTimeFactor: 3, samples: 3 });
  assert.deepEqual(realTimeFactorFromLog(""), { realTimeFactor: null, samples: 0 });
});

test("estimates are rounded so they never look more precise than they are", () => {
  assert.equal(formatDurationEstimate(42), "40 sec");
  assert.equal(formatDurationEstimate(9 * 60 + 20), "9 min");
  assert.equal(formatDurationEstimate(3.9 * 3600), "3 h 55 min");
  assert.equal(formatDurationEstimate(2 * 3600), "2 h");
  assert.equal(formatDurationEstimate(0), "a moment");
});
