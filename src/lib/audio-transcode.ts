import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

// Node ships no AAC decoder, so an .m4a reference - an iPhone voice memo, the most common way people
// record one - could not be measured: the reference analysis threw "Unsupported remote audio
// response" and was silently skipped (8 of 12 analyses in the generation log), leaving the
// consistency check with no picture of the real voice.
//
// The pure-JS option (@audio/decode-aac) is GPL-2.0, which would put licence obligations on anyone
// distributing the desktop app, so it is deliberately not used. macOS ships afconvert, which
// decodes AAC/ALAC through the system codecs. Elsewhere, the studio converts new uploads to WAV in
// the browser before they ever reach the server (see browser-reference-audio.ts).
const AFCONVERT = "/usr/bin/afconvert";

/** MP4/M4A/MOV family: an ISO base media file starts with a box whose type is "ftyp". */
export function isIsoMediaContainer(bytes: Uint8Array) {
  return bytes.length >= 12 && Buffer.from(bytes.buffer, bytes.byteOffset + 4, 4).toString("ascii") === "ftyp";
}

export async function canDecodeWithSystemCodec() {
  if (process.platform !== "darwin") return false;
  try {
    await fs.access(AFCONVERT);
    return true;
  } catch {
    return false;
  }
}

/** Decodes an M4A/AAC/ALAC buffer to a 16-bit PCM WAV buffer with the system codec. */
export async function transcodeIsoMediaToWav(bytes: Buffer) {
  if (!(await canDecodeWithSystemCodec())) {
    throw new Error("M4A audio can only be decoded on this computer after it is converted to WAV.");
  }
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "thalika-transcode-"));
  try {
    const input = path.join(directory, "input.m4a");
    const output = path.join(directory, "output.wav");
    await fs.writeFile(input, bytes);
    await promisify(execFile)(AFCONVERT, ["-f", "WAVE", "-d", "LEI16", input, output], { timeout: 60_000 });
    return await fs.readFile(output);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}
