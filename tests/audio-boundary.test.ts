import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  encodePcm24Wav,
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
