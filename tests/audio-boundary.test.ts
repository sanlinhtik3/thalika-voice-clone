import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  encodePcm24Wav,
  matchPcm24ChunkLoudness,
  measurePcm24Chunk,
  mergeWavFiles,
  smoothPcm24ChunkBoundaries,
} from "../src/lib/audio-utils";

const SAMPLE_RATE = 48_000;
const INT24_MAX = 0x7fffff;

function constantChunk(
  leadingSilenceSamples: number,
  speechSamples: number,
  trailingSilenceSamples: number,
) {
  const samples = new Float32Array(
    leadingSilenceSamples + speechSamples + trailingSilenceSamples,
  );
  samples.fill(0.4, leadingSilenceSamples, leadingSilenceSamples + speechSamples);
  return encodePcm24Wav([samples], SAMPLE_RATE);
}

function pcmData(wav: Buffer) {
  const dataMarker = wav.indexOf(Buffer.from("data"));
  assert.ok(dataMarker >= 0);
  const dataSize = wav.readUInt32LE(dataMarker + 4);
  return wav.subarray(dataMarker + 8, dataMarker + 8 + dataSize);
}

function sampleAt(data: Buffer, index: number) {
  return data.readIntLE(index * 3, 3) / INT24_MAX;
}

function longestDigitalSilence(data: Buffer) {
  const sampleCount = Math.floor(data.length / 3);
  let longest = 0;
  let current = 0;
  for (let index = 0; index < sampleCount; index += 1) {
    if (Math.abs(data.readIntLE(index * 3, 3)) <= 1) {
      current += 1;
      longest = Math.max(longest, current);
    } else {
      current = 0;
    }
  }
  return longest;
}

test("internal chunk boundaries fade speech and compensate existing digital silence", async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "thalika-boundary-test-"));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));

  const firstPath = path.join(directory, "first.wav");
  const secondPath = path.join(directory, "second.wav");
  const outputPath = path.join(directory, "merged.wav");
  const firstSpeechSamples = 4_800;
  const firstTrailingSilence = 480;
  const secondLeadingSilence = 720;
  const secondSpeechSamples = 4_800;

  await fs.writeFile(firstPath, constantChunk(0, firstSpeechSamples, firstTrailingSilence));
  await fs.writeFile(secondPath, constantChunk(secondLeadingSilence, secondSpeechSamples, 0));

  const firstFade = await smoothPcm24ChunkBoundaries(firstPath, {
    fadeIn: false,
    fadeOut: true,
  });
  const secondFade = await smoothPcm24ChunkBoundaries(secondPath, {
    fadeIn: true,
    fadeOut: false,
  });
  const insertedPauses = await mergeWavFiles([firstPath, secondPath], outputPath, [120]);

  assert.equal(firstFade.fadeOutSamples, 480);
  assert.equal(secondFade.fadeInSamples, 480);
  assert.ok(Math.abs(insertedPauses[0] - 95) < 0.01);

  const output = pcmData(await fs.readFile(outputPath));
  assert.equal(longestDigitalSilence(output), Math.round(SAMPLE_RATE * 0.12));

  const firstTailSample = sampleAt(output, firstSpeechSamples - 1);
  const secondSpeechStart =
    firstSpeechSamples +
    firstTrailingSilence +
    Math.round(SAMPLE_RATE * 0.095) +
    secondLeadingSilence;
  const secondOnsetSample = sampleAt(output, secondSpeechStart);
  const secondSettledSample = sampleAt(output, secondSpeechStart + 479);

  assert.ok(Math.abs(firstTailSample) < 0.002);
  assert.ok(Math.abs(secondOnsetSample) < 0.002);
  assert.ok(Math.abs(secondSettledSample) > 0.39);
});

test("chunk leveling closes a drift wider than the old 3 dB clamp", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "thalika-level-"));
  try {
    // Same tone, three very different levels: a 9 dB spread, wider than one boundary's worth.
    const paths = await Promise.all(
      [1, 0.35, 0.12].map(async (amplitude, index) => {
        const samples = new Float32Array(48_000);
        for (let i = 0; i < samples.length; i += 1) {
          samples[i] = Math.sin((2 * Math.PI * 220 * i) / 48_000) * amplitude;
        }
        const filePath = path.join(directory, `level-${index}.wav`);
        await fs.writeFile(filePath, encodePcm24Wav([samples], 48_000));
        return filePath;
      }),
    );

    const before = await Promise.all(
      paths.map(async (p) => measurePcm24Chunk(await fs.readFile(p)).activeRmsDbfs),
    );
    await matchPcm24ChunkLoudness(paths);
    const after = await Promise.all(
      paths.map(async (p) => measurePcm24Chunk(await fs.readFile(p)).activeRmsDbfs),
    );

    const spread = (values: number[]) => Math.max(...values) - Math.min(...values);
    assert.ok(spread(before) > 15, `fixture should start wide, got ${spread(before).toFixed(2)} dB`);
    assert.ok(
      spread(after) < spread(before) - 8,
      `leveling should close most of the gap: ${spread(before).toFixed(2)} -> ${spread(after).toFixed(2)} dB`,
    );
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("a mostly-silent chunk is left alone instead of being lifted into its noise floor", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "thalika-level-quiet-"));
  try {
    const loud = new Float32Array(48_000);
    for (let i = 0; i < loud.length; i += 1) loud[i] = Math.sin((2 * Math.PI * 220 * i) / 48_000) * 0.8;
    // 5% speech, 95% digital silence — no reliable speech level to match.
    const sparse = new Float32Array(48_000);
    for (let i = 0; i < 2_400; i += 1) sparse[i] = Math.sin((2 * Math.PI * 220 * i) / 48_000) * 0.05;

    const paths = await Promise.all(
      [loud, loud, sparse].map(async (samples, index) => {
        const filePath = path.join(directory, `quiet-${index}.wav`);
        await fs.writeFile(filePath, encodePcm24Wav([samples], 48_000));
        return filePath;
      }),
    );

    const adjustments = await matchPcm24ChunkLoudness(paths);
    assert.equal(adjustments[2], 0, "the sparse chunk must not be gained");
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
