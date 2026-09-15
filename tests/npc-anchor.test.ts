import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { encodePcm24Wav, excerptPcm24Speech, measurePcm24Chunk } from "../src/lib/audio-utils";
import { npcVoicesDir, outputsDir } from "../src/lib/file-utils";
import { deleteJob, saveJob } from "../src/lib/storage/job-store";
import { deleteNpcVoiceAnchor, getNpcVoiceAnchor, saveNpcVoiceAnchor } from "../src/lib/storage/npc-character-store";

const RATE = 48_000;
/** Speech-like bursts of tone separated by pauses: [seconds of sound, seconds of silence, ...]. */
function speech(pattern: number[], lead = 0.4) {
  const total = lead + pattern.reduce((sum, value) => sum + value, 0);
  const samples = new Float32Array(Math.round(total * RATE));
  let cursor = Math.round(lead * RATE);
  pattern.forEach((seconds, index) => {
    const length = Math.round(seconds * RATE);
    if (index % 2 === 0) for (let i = 0; i < length; i += 1) samples[cursor + i] = Math.sin((2 * Math.PI * 180 * i) / RATE) * 0.4;
    cursor += length;
  });
  return encodePcm24Wav([samples], RATE);
}

test("a short line is kept whole, with its leading silence dropped", () => {
  const result = excerptPcm24Speech(speech([8]), { maxSeconds: 20 });
  assert.equal(result.cut, "whole");
  assert.ok(result.seconds > 7.9 && result.seconds < 8.2, `${result.seconds}`);
});

test("a long line is cut inside a pause, never mid-word, and within the cap", () => {
  // 8 s + 0.3 s pause + 8 s + 0.3 s pause + 8 s: the last pause that fits under 20 s is the second.
  const result = excerptPcm24Speech(speech([8, 0.3, 8, 0.3, 8]), { maxSeconds: 20 });
  assert.equal(result.cut, "pause");
  assert.ok(result.seconds > 16.2 && result.seconds < 16.6, `cut at ${result.seconds}s, inside the pause after 16.3 s`);
  const tail = measurePcm24Chunk(result.wav);
  assert.ok(tail.durationSeconds <= 20);
});

test("with no pause at all the clip is cut at the cap with a fade", () => {
  const result = excerptPcm24Speech(speech([45]), { maxSeconds: 20 });
  assert.equal(result.cut, "hard");
  assert.ok(Math.abs(result.seconds - 20) < 0.05, `${result.seconds}`);
});

test("saving an NPC anchor from a 45 s line stores at most 20 s", async () => {
  const jobId = "job_test_npc_anchor";
  const audioFile = `voice_${jobId.slice(4)}.wav`;
  await fs.writeFile(path.join(outputsDir, audioFile), speech([12, 0.4, 12, 0.4, 20]));
  await saveJob({
    id: jobId, scriptId: "script_test", title: "npc anchor test", provider: "voxcpm2", format: "wav", speed: 1,
    emotion: "neutral", status: "completed", audioFile, productionMode: "game_npc", npcCharacterId: "npc_guardian",
    createdAt: "2000-01-01T00:00:00+00:00", content: "",
  });
  try {
    await saveNpcVoiceAnchor({ characterId: "npc_guardian", sourceJobId: jobId, referenceText: "a long opening line" });
    const anchor = await getNpcVoiceAnchor("npc_guardian");
    assert.ok(anchor, "anchor saved");
    const seconds = anchor!.referenceAudio.durationSeconds!;
    assert.ok(seconds <= 20 && seconds > 11, `anchor is ${seconds}s (was the whole 45 s line before)`);
    const stored = await fs.stat(path.join(npcVoicesDir, "npc_guardian.wav"));
    assert.ok(stored.size < 20.1 * RATE * 3 + 100, "file size matches the capped clip");
  } finally {
    await deleteNpcVoiceAnchor("npc_guardian");
    await deleteJob(jobId);
  }
});
