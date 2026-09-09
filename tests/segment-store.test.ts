import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  deleteSegmentDir,
  pruneSegmentDirs,
  readSegmentManifest,
  segmentDirPath,
  segmentRetention,
  stemFromMasterFile,
  writeSegmentManifest,
  type SegmentManifest,
} from "../src/lib/storage/segment-store";

function manifest(stem: string): SegmentManifest {
  return {
    version: 1,
    stem,
    jobId: "job_test",
    masterFile: `${stem}.wav`,
    createdAt: "2026-09-09T00:00:00.000Z",
    voice: { referenceFile: "reference.m4a", cloneStrength: 2.5, inferenceTimesteps: 16 },
    segments: [
      { index: 0, text: "မင်္ဂလာပါ။", pauseAfterMs: 260, seed: 11, rawFile: "raw-000.wav", durationSeconds: 1.5 },
      { index: 1, text: "ကျေးဇူးတင်ပါတယ်။", pauseAfterMs: 120, seed: 22, rawFile: "raw-001.wav", durationSeconds: 2.5 },
    ],
  };
}

test("a manifest round-trips, and a master filename resolves back to its stem", async () => {
  const stem = "voice_test_roundtrip_zzzz1";
  try {
    await writeSegmentManifest(manifest(stem));
    const loaded = await readSegmentManifest(stem);
    assert.equal(loaded?.segments.length, 2);
    assert.equal(loaded?.segments[1].seed, 22);
    assert.equal(stemFromMasterFile(`${stem}.wav`), stem);
  } finally {
    await deleteSegmentDir(stem);
  }
});

test("an unreadable or future-version manifest is ignored rather than half-trusted", async () => {
  const stem = "voice_test_badversion_zzzz2";
  try {
    await fs.mkdir(segmentDirPath(stem), { recursive: true });
    await fs.writeFile(path.join(segmentDirPath(stem), "manifest.json"), '{"version":99}', "utf8");
    assert.equal(await readSegmentManifest(stem), undefined);

    await fs.writeFile(path.join(segmentDirPath(stem), "manifest.json"), "not json", "utf8");
    assert.equal(await readSegmentManifest(stem), undefined);
  } finally {
    await deleteSegmentDir(stem);
  }
});

test("pruning keeps the newest sidecars and drops the rest", async () => {
  // Runs against a scratch directory: pruning the real outputs folder from a test would delete
  // sidecars belonging to actual generations.
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "thalika-prune-"));
  try {
    // Stems are timestamp-prefixed, so lexical order is chronological.
    for (const name of ["voice_a", "voice_b", "voice_c", "voice_d"]) {
      await fs.mkdir(path.join(directory, `${name}.segments`), { recursive: true });
    }
    await fs.mkdir(path.join(directory, "not-a-sidecar"), { recursive: true });

    const removed = await pruneSegmentDirs(2, directory);
    assert.deepEqual(removed, ["voice_a.segments", "voice_b.segments"]);

    const left = (await fs.readdir(directory)).sort();
    assert.deepEqual(left, ["not-a-sidecar", "voice_c.segments", "voice_d.segments"]);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("retention is configurable and never negative", () => {
  const original = process.env.THALIKA_SEGMENT_RETENTION;
  try {
    delete process.env.THALIKA_SEGMENT_RETENTION;
    assert.equal(segmentRetention(), 10);
    process.env.THALIKA_SEGMENT_RETENTION = "3";
    assert.equal(segmentRetention(), 3);
    process.env.THALIKA_SEGMENT_RETENTION = "-1";
    assert.equal(segmentRetention(), 10, "a negative limit falls back to the default");
    process.env.THALIKA_SEGMENT_RETENTION = "nonsense";
    assert.equal(segmentRetention(), 10);
  } finally {
    if (original === undefined) delete process.env.THALIKA_SEGMENT_RETENTION;
    else process.env.THALIKA_SEGMENT_RETENTION = original;
  }
});
