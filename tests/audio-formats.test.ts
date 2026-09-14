import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { canDecodeWithSystemCodec, isIsoMediaContainer } from "../src/lib/audio-transcode";
import { convertRemoteAudioToPcm24Wav, encodePcm24Wav, measurePcm24Chunk } from "../src/lib/audio-utils";

const RATE = 48_000;
function tone(frequency = 220, seconds = 1) {
  const samples = new Float32Array(RATE * seconds);
  for (let index = 0; index < samples.length; index += 1) samples[index] = Math.sin((2 * Math.PI * frequency * index) / RATE) * 0.5;
  return samples;
}

// Hand-built WAV with an arbitrary fmt chunk, to exercise formats our own encoder never writes.
function wavWith(fmtTag: number, bits: number, samples: Float32Array, extensibleSubFormat?: number) {
  const bytesPerSample = bits / 8;
  const fmtSize = extensibleSubFormat === undefined ? 16 : 40;
  const data = Buffer.alloc(samples.length * bytesPerSample);
  samples.forEach((sample, index) => {
    if (bits === 32 && (fmtTag === 3 || extensibleSubFormat === 3)) data.writeFloatLE(sample, index * 4);
    else data.writeInt16LE(Math.round(sample * 0x7fff), index * 2);
  });
  const fmt = Buffer.alloc(fmtSize);
  fmt.writeUInt16LE(fmtTag, 0);
  fmt.writeUInt16LE(1, 2);
  fmt.writeUInt32LE(RATE, 4);
  fmt.writeUInt32LE(RATE * bytesPerSample, 8);
  fmt.writeUInt16LE(bytesPerSample, 12);
  fmt.writeUInt16LE(bits, 14);
  if (extensibleSubFormat !== undefined) {
    fmt.writeUInt16LE(22, 16);
    fmt.writeUInt16LE(bits, 18);
    fmt.writeUInt16LE(extensibleSubFormat, 24);
  }
  const header = Buffer.alloc(12);
  header.write("RIFF", 0);
  header.writeUInt32LE(4 + 8 + fmtSize + 8 + data.length, 4);
  header.write("WAVE", 8);
  const chunk = (id: string, body: Buffer) => {
    const head = Buffer.alloc(8);
    head.write(id, 0);
    head.writeUInt32LE(body.length, 4);
    return Buffer.concat([head, body]);
  };
  return Buffer.concat([header, chunk("fmt ", fmt), chunk("data", data)]);
}

test("WAVE_FORMAT_EXTENSIBLE and 32-bit float WAVs are measured like plain PCM", async () => {
  const reference = measurePcm24Chunk(encodePcm24Wav([tone()], RATE));
  for (const [label, wav] of [
    ["extensible PCM (what afconvert writes)", wavWith(0xfffe, 16, tone(), 1)],
    ["IEEE float (Audacity's default export)", wavWith(3, 32, tone())],
    ["extensible float", wavWith(0xfffe, 32, tone(), 3)],
  ] as const) {
    const measured = measurePcm24Chunk((await convertRemoteAudioToPcm24Wav(wav)).wav);
    assert.ok(Math.abs(measured.pitchHz - reference.pitchHz) < 1, `${label}: pitch ${measured.pitchHz}`);
    assert.ok(Math.abs(measured.activeRmsDbfs - reference.activeRmsDbfs) < 0.2, `${label}: level`);
  }
});

test("M4A is recognised by its ftyp box, not by a file name", () => {
  const m4aHead = Buffer.from([0, 0, 0, 0x20, ...Buffer.from("ftypM4A ")]);
  assert.equal(isIsoMediaContainer(m4aHead), true);
  assert.equal(isIsoMediaContainer(encodePcm24Wav([tone()], RATE)), false);
});

test("an M4A voice memo is decoded and measured (macOS system codec)", async (context) => {
  if (!(await canDecodeWithSystemCodec())) return context.skip("afconvert is macOS-only; the browser converts uploads elsewhere");
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "thalika-m4a-test-"));
  try {
    const wavPath = path.join(directory, "tone.wav");
    const m4aPath = path.join(directory, "tone.m4a");
    await fs.writeFile(wavPath, encodePcm24Wav([tone(180, 2)], RATE));
    execFileSync("/usr/bin/afconvert", ["-f", "m4af", "-d", "aac", wavPath, m4aPath]);
    const measured = measurePcm24Chunk((await convertRemoteAudioToPcm24Wav(await fs.readFile(m4aPath))).wav);
    assert.ok(Math.abs(measured.pitchHz - 180) / 180 < 0.03, `pitch after AAC round trip: ${measured.pitchHz}`);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
