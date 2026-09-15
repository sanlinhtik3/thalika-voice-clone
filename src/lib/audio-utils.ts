import { createReadStream, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { once } from "node:events";
import decodeMp3 from "@audio/decode-mp3";
import { isIsoMediaContainer, transcodeIsoMediaToWav } from "./audio-transcode";
import type { OutputFormat } from "./types";

const PCM_AUDIO_FORMAT = 1;
const IEEE_FLOAT_AUDIO_FORMAT = 3;
// WAVE_FORMAT_EXTENSIBLE: the real sample format is the first two bytes of a sub-format GUID.
// macOS afconvert always writes it, and so do many DAWs and phone recorders.
const EXTENSIBLE_AUDIO_FORMAT = 0xfffe;

/** The sample format a fmt chunk actually describes, unwrapping WAVE_FORMAT_EXTENSIBLE. */
function effectiveAudioFormat(fmtChunk: Buffer) {
  const tag = fmtChunk.readUInt16LE(0);
  if (tag === EXTENSIBLE_AUDIO_FORMAT && fmtChunk.length >= 26) return fmtChunk.readUInt16LE(24);
  return tag;
}
const MASTER_SAMPLE_RATE = 48_000;
const MASTER_CHANNELS = 1;
const MASTER_BITS_PER_SAMPLE = 24;

interface ParsedWav {
  audioFormat: number;
  channels: number;
  sampleRate: number;
  byteRate: number;
  blockAlign: number;
  bitsPerSample: number;
  data: Buffer;
}

interface ParsedWavFile extends Omit<ParsedWav, "data"> {
  filePath: string;
  dataStart: number;
  dataSize: number;
}

export interface PcmWavConversionResult {
  wav: Buffer;
  remoteFormat: OutputFormat;
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
}

async function readExact(
  handle: FileHandle,
  length: number,
  position: number,
) {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buffer, 0, length, position);
  if (bytesRead !== length) {
    throw new Error("Invalid WAV file.");
  }

  return buffer;
}

async function parsePcmWavFile(filePath: string): Promise<ParsedWavFile> {
  const handle = await fs.open(filePath, "r");

  try {
    const header = await readExact(handle, 12, 0);
    if (
      header.toString("ascii", 0, 4) !== "RIFF" ||
      header.toString("ascii", 8, 12) !== "WAVE"
    ) {
      throw new Error("Invalid WAV file.");
    }

    const stat = await handle.stat();
    let position = 12;
    let fmt: Omit<ParsedWav, "data"> | undefined;
    let dataStart: number | undefined;
    let dataSize: number | undefined;

    while (position + 8 <= stat.size) {
      const chunkHeader = await readExact(handle, 8, position);
      const chunkId = chunkHeader.toString("ascii", 0, 4);
      const chunkSize = chunkHeader.readUInt32LE(4);
      const chunkDataStart = position + 8;

      if (chunkId === "fmt ") {
        if (chunkSize < 16) {
          throw new Error("Invalid WAV format chunk.");
        }

        const format = await readExact(handle, 16, chunkDataStart);
        fmt = {
          audioFormat: format.readUInt16LE(0),
          channels: format.readUInt16LE(2),
          sampleRate: format.readUInt32LE(4),
          byteRate: format.readUInt32LE(8),
          blockAlign: format.readUInt16LE(12),
          bitsPerSample: format.readUInt16LE(14),
        };
      }

      if (chunkId === "data") {
        dataStart = chunkDataStart;
        dataSize = chunkSize;
      }

      if (fmt && dataStart !== undefined && dataSize !== undefined) {
        break;
      }

      position = chunkDataStart + chunkSize + (chunkSize % 2);
    }

    if (!fmt || dataStart === undefined || dataSize === undefined) {
      throw new Error("WAV file is missing audio data.");
    }

    if (fmt.audioFormat !== PCM_AUDIO_FORMAT) {
      throw new Error("Only PCM WAV audio is supported.");
    }

    return {
      ...fmt,
      filePath,
      dataStart,
      dataSize,
    };
  } finally {
    await handle.close();
  }
}

function parsePcmWavBuffer(buffer: Buffer): ParsedWav {
  if (
    buffer.length < 12 ||
    buffer.toString("ascii", 0, 4) !== "RIFF" ||
    buffer.toString("ascii", 8, 12) !== "WAVE"
  ) {
    throw new Error("Invalid WAV file.");
  }

  let position = 12;
  let fmt: Omit<ParsedWav, "data"> | undefined;
  let data: Buffer | undefined;

  while (position + 8 <= buffer.length) {
    const chunkId = buffer.toString("ascii", position, position + 4);
    const chunkSize = buffer.readUInt32LE(position + 4);
    const chunkDataStart = position + 8;
    const chunkDataEnd = chunkDataStart + chunkSize;

    if (chunkDataEnd > buffer.length) {
      throw new Error("Invalid WAV chunk size.");
    }

    if (chunkId === "fmt ") {
      if (chunkSize < 16) {
        throw new Error("Invalid WAV format chunk.");
      }

      fmt = {
        audioFormat: effectiveAudioFormat(buffer.subarray(chunkDataStart, chunkDataEnd)),
        channels: buffer.readUInt16LE(chunkDataStart + 2),
        sampleRate: buffer.readUInt32LE(chunkDataStart + 4),
        byteRate: buffer.readUInt32LE(chunkDataStart + 8),
        blockAlign: buffer.readUInt16LE(chunkDataStart + 12),
        bitsPerSample: buffer.readUInt16LE(chunkDataStart + 14),
      };
    }

    if (chunkId === "data") {
      data = buffer.subarray(chunkDataStart, chunkDataEnd);
    }

    if (fmt && data) {
      break;
    }

    position = chunkDataEnd + (chunkSize % 2);
  }

  if (!fmt || !data) {
    throw new Error("WAV file is missing audio data.");
  }

  // Integer PCM and 32-bit float are both decodable; callers that need the 24-bit master format
  // (merge, measure, validate) still check audioFormat themselves.
  const floatFormat = fmt.audioFormat === IEEE_FLOAT_AUDIO_FORMAT && fmt.bitsPerSample === 32;
  if (fmt.audioFormat !== PCM_AUDIO_FORMAT && !floatFormat) {
    throw new Error("Only PCM or 32-bit float WAV audio is supported.");
  }

  return { ...fmt, data };
}

function createPcmWavHeader(
  wav: Omit<ParsedWav, "data">,
  dataSize: number,
) {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(wav.audioFormat, 20);
  header.writeUInt16LE(wav.channels, 22);
  header.writeUInt32LE(wav.sampleRate, 24);
  header.writeUInt32LE(wav.byteRate, 28);
  header.writeUInt16LE(wav.blockAlign, 32);
  header.writeUInt16LE(wav.bitsPerSample, 34);
  header.write("data", 36);
  header.writeUInt32LE(dataSize, 40);
  return header;
}

function writePart(stream: ReturnType<typeof createWriteStream>, part: Buffer) {
  if (!stream.write(part)) {
    return once(stream, "drain").then(() => undefined);
  }

  return Promise.resolve();
}

export function detectAudioBufferFormat(bytes: Uint8Array): OutputFormat {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (
    buffer.length >= 12 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WAVE"
  ) {
    return "wav";
  }

  if (
    (buffer.length >= 3 && buffer.toString("ascii", 0, 3) === "ID3") ||
    (buffer.length >= 2 &&
      buffer[0] === 0xff &&
      (buffer[1] & 0xe0) === 0xe0)
  ) {
    return "mp3";
  }

  throw new Error("Unsupported remote audio response.");
}

export async function detectAudioFileFormat(
  filePath: string,
): Promise<OutputFormat> {
  const handle = await fs.open(filePath, "r");

  try {
    const buffer = Buffer.alloc(12);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return detectAudioBufferFormat(buffer.subarray(0, bytesRead));
  } finally {
    await handle.close();
  }
}

function decodePcmSample(
  data: Buffer,
  position: number,
  bitsPerSample: number,
  audioFormat = PCM_AUDIO_FORMAT,
) {
  if (audioFormat === IEEE_FLOAT_AUDIO_FORMAT) {
    return data.readFloatLE(position);
  }

  if (bitsPerSample === 16) {
    return data.readInt16LE(position) / 0x8000;
  }

  if (bitsPerSample === 24) {
    return data.readIntLE(position, 3) / 0x800000;
  }

  if (bitsPerSample === 32) {
    return data.readInt32LE(position) / 0x80000000;
  }

  throw new Error(`Unsupported PCM WAV bit depth: ${bitsPerSample}.`);
}

function pcmWavToChannelData(wav: ParsedWav) {
  const bytesPerSample = wav.bitsPerSample / 8;
  if (!Number.isInteger(bytesPerSample) || wav.blockAlign <= 0) {
    throw new Error("Invalid PCM WAV block alignment.");
  }

  const sampleCount = Math.floor(wav.data.length / wav.blockAlign);
  const channels = Array.from(
    { length: wav.channels },
    () => new Float32Array(sampleCount),
  );

  for (let sampleIndex = 0; sampleIndex < sampleCount; sampleIndex += 1) {
    for (let channelIndex = 0; channelIndex < wav.channels; channelIndex += 1) {
      channels[channelIndex][sampleIndex] = decodePcmSample(
        wav.data,
        sampleIndex * wav.blockAlign + channelIndex * bytesPerSample,
        wav.bitsPerSample,
        wav.audioFormat,
      );
    }
  }

  return channels;
}

function resampleLinear(channel: Float32Array, sourceRate: number, targetRate: number) {
  if (sourceRate === targetRate) return channel;
  if (!(sourceRate > 0) || !(targetRate > 0)) throw new Error("Invalid audio sample rate.");
  const outputLength = Math.max(1, Math.round((channel.length * targetRate) / sourceRate));
  const output = new Float32Array(outputLength);
  const scale = sourceRate / targetRate;
  for (let index = 0; index < outputLength; index += 1) {
    const position = index * scale;
    const left = Math.min(channel.length - 1, Math.floor(position));
    const right = Math.min(channel.length - 1, left + 1);
    const mix = position - left;
    output[index] = channel[left] * (1 - mix) + channel[right] * mix;
  }
  return output;
}

export function encodePcm24Wav(
  channelData: Float32Array[],
  sampleRate: number,
) {
  if (!channelData.length || channelData.some((channel) => channel.length === 0)) {
    throw new Error("Remote audio must contain at least one non-empty channel.");
  }

  const masteredChannels = channelData.map((channel) => resampleLinear(channel, sampleRate, MASTER_SAMPLE_RATE));
  const sampleCount = Math.min(...masteredChannels.map((channel) => channel.length));
  const bytesPerSample = MASTER_BITS_PER_SAMPLE / 8;
  const blockAlign = MASTER_CHANNELS * bytesPerSample;
  const byteRate = MASTER_SAMPLE_RATE * blockAlign;
  const pcmData = Buffer.alloc(sampleCount * blockAlign);

  for (let sampleIndex = 0; sampleIndex < sampleCount; sampleIndex += 1) {
    const mixedSample =
      masteredChannels.reduce((sum, channel) => sum + channel[sampleIndex], 0) /
      masteredChannels.length;
    // A NaN/Infinity sample (e.g. from a corrupt MP3 decode) would make writeIntLE throw
    // RangeError and crash the whole merge. Treat non-finite samples as silence.
    const finiteSample = Number.isFinite(mixedSample) ? mixedSample : 0;
    const sample = Math.max(-1, Math.min(1, finiteSample));
    const integerSample =
      sample < 0
        ? Math.round(sample * 0x800000)
        : Math.round(sample * 0x7fffff);
    pcmData.writeIntLE(integerSample, sampleIndex * blockAlign, bytesPerSample);
  }

  const format: Omit<ParsedWav, "data"> = {
    audioFormat: PCM_AUDIO_FORMAT,
    channels: MASTER_CHANNELS,
    sampleRate: MASTER_SAMPLE_RATE,
    byteRate,
    blockAlign,
    bitsPerSample: MASTER_BITS_PER_SAMPLE,
  };

  return Buffer.concat([createPcmWavHeader(format, pcmData.length), pcmData]);
}

export async function convertRemoteAudioToPcm24Wav(
  input: Buffer,
): Promise<PcmWavConversionResult> {
  // M4A/AAC (voice memos) is decoded through the system codec first; see audio-transcode.ts.
  const bytes = isIsoMediaContainer(input) ? await transcodeIsoMediaToWav(input) : input;
  const remoteFormat = detectAudioBufferFormat(bytes);
  let decoded: { channelData: Float32Array[]; sampleRate: number };
  if (remoteFormat === "mp3") {
    decoded = await decodeMp3(bytes);
  } else {
    const parsed = parsePcmWavBuffer(bytes);
    decoded = {
      channelData: pcmWavToChannelData(parsed),
      sampleRate: parsed.sampleRate,
    };
  }
  const { channelData, sampleRate } = decoded;

  const wav = encodePcm24Wav(channelData, sampleRate);
  validatePcm24MasterBuffer(wav);

  return {
    wav,
    remoteFormat,
    sampleRate: MASTER_SAMPLE_RATE,
    channels: MASTER_CHANNELS,
    bitsPerSample: MASTER_BITS_PER_SAMPLE,
  };
}

// Playback length of a PCM master buffer, used to detect VoxCPM "bad cases" (a take far longer
// than the text warrants — a repeat or a leaked reference echo) by its chars-per-second.
export function pcm24DurationSeconds(buffer: Buffer) {
  const wav = parsePcmWavBuffer(buffer);
  return wav.byteRate > 0 ? wav.data.length / wav.byteRate : 0;
}

export function validatePcm24MasterBuffer(buffer: Buffer) {
  const wav = parsePcmWavBuffer(buffer);

  if (
    wav.audioFormat !== PCM_AUDIO_FORMAT ||
    wav.sampleRate !== MASTER_SAMPLE_RATE ||
    wav.channels !== MASTER_CHANNELS ||
    wav.bitsPerSample !== MASTER_BITS_PER_SAMPLE
  ) {
    throw new Error("Generated WAV chunk does not match the PCM master format.");
  }
}

export function getPunctuationAwarePauseMilliseconds(scriptChunk: string) {
  const trimmed = scriptChunk.trim();

  if (/[။.!?]$/u.test(trimmed)) {
    return 260;
  }

  if (/[၊,;:]$/u.test(trimmed)) {
    return 160;
  }

  return 120;
}

const INT24_MAX = 0x7fffff;
const INT24_MIN = -0x800000;
// Master to -1 dBFS so output level is consistent and "produced" without inter-sample clipping.
const MASTER_PEAK_TARGET_DBFS = -1;
// Short edge fades remove the start/end click of a hard PCM cut.
const MASTER_FADE_MILLISECONDS = 4;
// Cap the lift so a quiet/near-silent take is not amplified into its own noise floor.
const MASTER_MAX_GAIN = 6;
// Skip very long files to keep this in-memory pass bounded (~25 min at the master format).
const MASTER_MAX_DATA_BYTES = 256 * 1024 * 1024;
// Internal chunk boundaries need their own short envelope. The final master fade only protects the
// beginning/end of the whole file and cannot prevent a zero-to-speech jump after an inserted pause.
const CHUNK_BOUNDARY_FADE_MILLISECONDS = 10;
// Only compensate literal digital silence already present at chunk edges. Low-level room tone is
// intentionally preserved and must not be mistaken for removable silence.
const DIGITAL_SILENCE_SAMPLE_THRESHOLD = 1;
const MAX_EDGE_SILENCE_SCAN_MILLISECONDS = 500;

// A chunk counts as voiced above this fraction of its own peak (~ -36 dBFS relative).
const SILENCE_THRESHOLD_RATIO = 0.015;
// Always keep this much audio around the voiced region so a soft onset/tail is never clipped.
const SILENCE_GUARD_MILLISECONDS = 25;
// Chunk leveling budget, measured rather than guessed: a two-chunk Burmese take already drifted
// 3.31 dB between segments, so the old +/-3 dB clamp was fully consumed by a single boundary and a
// longer script would still audibly change loudness segment to segment. +/-6 dB covers a 12 dB
// spread while staying far short of flattening intentional expression, and the peak-safe cap below
// still prevents any chunk from being lifted into clipping.
export const CHUNK_LEVEL_MAX_ADJUSTMENT_DB = 6;
// A chunk that is mostly silence has no reliable speech level; lifting it just raises its noise
// floor, so leave it alone rather than matching it to the median.
const CHUNK_LEVEL_MIN_ACTIVE_RATIO = 0.2;

export interface PcmChunkMetrics {
  durationSeconds: number;
  activeRmsDbfs: number;
  peakDbfs: number;
  activeRatio: number;
  pitchHz: number;
  pitchConfidence: number;
  zeroCrossingRate: number;
  dynamicsDb: number;
}

function dbfs(amplitude: number) {
  return amplitude > 0 ? 20 * Math.log10(amplitude) : -Infinity;
}

function standardDeviation(values: number[]) {
  if (values.length < 2) return 0;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length);
}

// Fundamental frequency of ONE short frame by normalized autocorrelation, or undefined when the
// frame is not clearly periodic (unvoiced consonant, breath, silence).
function framePitch(signal: Float32Array, analysisRate: number) {
  let mean = 0;
  for (const value of signal) mean += value;
  mean /= signal.length;
  const centered = signal.map((value) => value - mean);

  const minimumLag = Math.max(2, Math.floor(analysisRate / 420));
  const maximumLag = Math.min(centered.length - 2, Math.ceil(analysisRate / 65));
  if (maximumLag <= minimumLag + 2) return undefined;
  const correlations = new Float32Array(maximumLag + 2);
  let bestCorrelation = 0;
  for (let lag = minimumLag; lag <= maximumLag; lag += 1) {
    let correlation = 0;
    let energyA = 0;
    let energyB = 0;
    for (let index = 0; index < centered.length - lag; index += 1) {
      const left = centered[index];
      const right = centered[index + lag];
      correlation += left * right;
      energyA += left * left;
      energyB += right * right;
    }
    correlations[lag] = energyA > 0 && energyB > 0 ? correlation / Math.sqrt(energyA * energyB) : 0;
    bestCorrelation = Math.max(bestCorrelation, correlations[lag]);
  }
  // A periodic signal correlates almost perfectly at EVERY multiple of its period, and longer lags
  // (shorter overlap) often score a hair higher, so the global maximum picked sub-harmonics - a
  // 310 Hz tone read as 103 Hz. The fundamental is the SHORTEST lag whose peak is near the best.
  for (let lag = minimumLag + 1; lag < maximumLag; lag += 1) {
    const isPeak = correlations[lag] >= correlations[lag - 1] && correlations[lag] >= correlations[lag + 1];
    if (isPeak && correlations[lag] >= bestCorrelation * 0.9) {
      return correlations[lag] >= VOICED_FRAME_CORRELATION ? { hz: analysisRate / lag, correlation: correlations[lag] } : undefined;
    }
  }
  return undefined;
}

// A frame counts as voiced when its autocorrelation peak is at least this strong.
const VOICED_FRAME_CORRELATION = 0.5;
const PITCH_FRAME_SECONDS = 0.05; // >= 3 periods of the lowest pitch searched (65 Hz)
const MAX_PITCH_FRAMES = 240; // bounds the cost on a 60 s chunk
const MIN_VOICED_FRAMES = 5;

/**
 * Median fundamental over many voiced frames across the whole take.
 *
 * The previous estimate used ONE 1.2 s window at the loudest spot. On real speech that window mixes
 * voiced and unvoiced sound, so its confidence was often barely above threshold (0.21 was
 * observed) and a single unlucky window could flag a consistent take as "higher pitch". A median
 * over up to 240 voiced 50 ms frames is the standard robust estimate; confidence is the share of
 * loud frames that were clearly voiced.
 */
function estimatePitch(samples: Float32Array, sampleRate: number) {
  const downsample = Math.max(1, Math.floor(sampleRate / 12_000));
  const analysisRate = sampleRate / downsample;
  const frameSource = Math.round(sampleRate * PITCH_FRAME_SECONDS);
  if (samples.length < frameSource) return { pitchHz: 0, pitchConfidence: 0 };

  const frameCount = Math.floor(samples.length / frameSource);
  const energies = new Float32Array(frameCount);
  for (let frame = 0; frame < frameCount; frame += 1) {
    let energy = 0;
    for (let index = frame * frameSource; index < (frame + 1) * frameSource; index += downsample) {
      energy += samples[index] ** 2;
    }
    energies[frame] = energy;
  }
  // Only loud frames can be voiced speech; quiet ones are pauses, breaths and room tone.
  const sortedEnergies = Array.from(energies).sort((left, right) => left - right);
  const loudThreshold = sortedEnergies[Math.floor(sortedEnergies.length * 0.5)] || 0;
  const loudFrames: number[] = [];
  for (let frame = 0; frame < frameCount; frame += 1) {
    if (energies[frame] > 0 && energies[frame] >= loudThreshold) loudFrames.push(frame);
  }
  const step = Math.max(1, Math.floor(loudFrames.length / MAX_PITCH_FRAMES));

  const pitches: number[] = [];
  let analysed = 0;
  const frameLength = Math.floor(frameSource / downsample);
  for (let position = 0; position < loudFrames.length; position += step) {
    const start = loudFrames[position] * frameSource;
    const signal = new Float32Array(frameLength);
    for (let index = 0; index < frameLength; index += 1) signal[index] = samples[start + index * downsample] || 0;
    analysed += 1;
    const pitch = framePitch(signal, analysisRate);
    if (pitch) pitches.push(pitch.hz);
  }

  if (pitches.length < MIN_VOICED_FRAMES || analysed === 0) return { pitchHz: 0, pitchConfidence: 0 };
  const sortedPitches = pitches.sort((left, right) => left - right);
  return {
    pitchHz: sortedPitches[Math.floor(sortedPitches.length / 2)],
    pitchConfidence: pitches.length / analysed,
  };
}

export function measurePcm24Chunk(buffer: Buffer): PcmChunkMetrics {
  const wav = parsePcmWavBuffer(buffer);
  if (wav.sampleRate !== MASTER_SAMPLE_RATE || wav.channels !== 1 || wav.bitsPerSample !== 24) {
    throw new Error("Generated WAV chunk does not match the PCM master format.");
  }

  const sampleCount = Math.floor(wav.data.length / 3);
  if (sampleCount === 0) {
    return {
      durationSeconds: 0,
      activeRmsDbfs: -Infinity,
      peakDbfs: -Infinity,
      activeRatio: 0,
      pitchHz: 0,
      pitchConfidence: 0,
      zeroCrossingRate: 0,
      dynamicsDb: 0,
    };
  }

  const samples = new Float32Array(sampleCount);
  let peak = 0;
  for (let index = 0; index < sampleCount; index += 1) {
    const sample = wav.data.readIntLE(index * 3, 3) / INT24_MAX;
    samples[index] = sample;
    peak = Math.max(peak, Math.abs(sample));
  }

  const activeThreshold = Math.max(peak * SILENCE_THRESHOLD_RATIO, Math.pow(10, -60 / 20));
  let activeSamples = 0;
  let squareSum = 0;
  let zeroCrossings = 0;
  let previousActiveSample = 0;
  let hasPreviousActiveSample = false;
  const windowSamples = Math.max(1, Math.round(wav.sampleRate * 0.1));
  const windowLevels: number[] = [];
  let windowSquareSum = 0;
  let windowActiveSamples = 0;
  for (let index = 0; index < sampleCount; index += 1) {
    const sample = samples[index];
    if (Math.abs(sample) >= activeThreshold) {
      squareSum += sample * sample;
      activeSamples += 1;
      windowSquareSum += sample * sample;
      windowActiveSamples += 1;
      if (hasPreviousActiveSample && Math.sign(sample) !== Math.sign(previousActiveSample)) zeroCrossings += 1;
      previousActiveSample = sample;
      hasPreviousActiveSample = true;
    }
    if ((index + 1) % windowSamples === 0 || index === sampleCount - 1) {
      if (windowActiveSamples > windowSamples * 0.08) {
        windowLevels.push(dbfs(Math.sqrt(windowSquareSum / windowActiveSamples)));
      }
      windowSquareSum = 0;
      windowActiveSamples = 0;
    }
  }

  const activeRms = activeSamples > 0 ? Math.sqrt(squareSum / activeSamples) : 0;
  const pitch = estimatePitch(samples, wav.sampleRate);
  return {
    durationSeconds: wav.data.length / wav.byteRate,
    activeRmsDbfs: dbfs(activeRms),
    peakDbfs: dbfs(peak),
    activeRatio: activeSamples / sampleCount,
    ...pitch,
    zeroCrossingRate: activeSamples > 1 ? zeroCrossings / (activeSamples - 1) : 0,
    dynamicsDb: standardDeviation(windowLevels.filter(Number.isFinite)),
  };
}

function median(values: number[]) {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export async function matchPcm24ChunkLoudness(filePaths: string[]) {
  const buffers = await Promise.all(filePaths.map((filePath) => fs.readFile(filePath)));
  const metrics = buffers.map(measurePcm24Chunk);
  const validLevels = metrics.map((item) => item.activeRmsDbfs).filter(Number.isFinite);
  if (validLevels.length < 2) return metrics.map(() => 0);

  const targetDbfs = median(validLevels);
  const adjustments: number[] = [];

  for (const [index, buffer] of buffers.entries()) {
    const metric = metrics[index];
    if (!Number.isFinite(metric.activeRmsDbfs) || !Number.isFinite(metric.peakDbfs)) {
      adjustments.push(0);
      continue;
    }
    if (metric.activeRatio < CHUNK_LEVEL_MIN_ACTIVE_RATIO) {
      adjustments.push(0);
      continue;
    }

    const requestedDb = Math.max(
      -CHUNK_LEVEL_MAX_ADJUSTMENT_DB,
      Math.min(CHUNK_LEVEL_MAX_ADJUSTMENT_DB, targetDbfs - metric.activeRmsDbfs),
    );
    const peakSafeDb = MASTER_PEAK_TARGET_DBFS - metric.peakDbfs;
    const adjustmentDb = Math.min(requestedDb, peakSafeDb);
    adjustments.push(adjustmentDb);
    if (Math.abs(adjustmentDb) < 0.1) continue;

    const wav = parsePcmWavBuffer(buffer);
    const gain = Math.pow(10, adjustmentDb / 20);
    for (let sample = 0; sample < wav.data.length / 3; sample += 1) {
      const value = wav.data.readIntLE(sample * 3, 3) * gain;
      wav.data.writeIntLE(
        Math.max(INT24_MIN, Math.min(INT24_MAX, Math.round(value))),
        sample * 3,
        3,
      );
    }
    await fs.writeFile(filePaths[index], buffer);
  }

  return adjustments;
}

// Trim leading/trailing near-silence from one 24-bit chunk so the only inter-chunk gap is the
// controlled punctuation pause (VoxCPM pads each chunk with variable silence → choppy rhythm).
// Conservative by design: a per-chunk relative threshold plus a guard margin, so worst case it
// trims slightly less, never into speech.
export async function trimSilenceEdges(filePath: string) {
  const wav = await parsePcmWavFile(filePath);
  const bytesPerSample = wav.bitsPerSample / 8;
  if (bytesPerSample !== 3 || wav.dataSize === 0) return;

  const handle = await fs.open(filePath, "r");
  let data: Buffer;
  try {
    data = Buffer.alloc(wav.dataSize);
    const { bytesRead } = await handle.read(data, 0, wav.dataSize, wav.dataStart);
    if (bytesRead !== wav.dataSize) return;
  } finally {
    await handle.close();
  }

  const sampleCount = Math.floor(wav.dataSize / bytesPerSample);
  if (sampleCount === 0) return;

  let peak = 0;
  for (let i = 0; i < sampleCount; i += 1) {
    const magnitude = Math.abs(data.readIntLE(i * bytesPerSample, bytesPerSample));
    if (magnitude > peak) peak = magnitude;
  }
  if (peak === 0) return; // entirely silent — leave it for the merge/pause logic

  const threshold = peak * SILENCE_THRESHOLD_RATIO;
  let first = 0;
  while (first < sampleCount && Math.abs(data.readIntLE(first * bytesPerSample, bytesPerSample)) <= threshold) first += 1;
  let last = sampleCount - 1;
  while (last > first && Math.abs(data.readIntLE(last * bytesPerSample, bytesPerSample)) <= threshold) last -= 1;
  if (first >= last) return;

  const guard = Math.round((wav.sampleRate * SILENCE_GUARD_MILLISECONDS) / 1000);
  const start = Math.max(0, first - guard);
  const end = Math.min(sampleCount, last + 1 + guard);
  if (start === 0 && end === sampleCount) return; // nothing to trim

  const trimmed = data.subarray(start * bytesPerSample, end * bytesPerSample);
  const header = createPcmWavHeader(wav, trimmed.length);
  await fs.writeFile(filePath, Buffer.concat([header, trimmed]));
}

export interface ChunkBoundaryFadeOptions {
  fadeIn?: boolean;
  fadeOut?: boolean;
  fadeMilliseconds?: number;
}

/**
 * Smooth only internal speech boundaries. VoxCPM chunks can begin with a full-amplitude sample
 * after digital silence; direct concatenation makes that transition audible as a tiny hitch/click.
 * The envelope begins at the first active sample and ends at the last active sample, preserving
 * the quiet guard audio retained by trimSilenceEdges.
 */
export async function smoothPcm24ChunkBoundaries(
  filePath: string,
  options: ChunkBoundaryFadeOptions = {},
) {
  const wav = await parsePcmWavFile(filePath);
  const bytesPerSample = wav.bitsPerSample / 8;
  if (bytesPerSample !== 3 || wav.dataSize === 0) {
    return { fadeInSamples: 0, fadeOutSamples: 0 };
  }

  const handle = await fs.open(filePath, "r+");
  try {
    const data = Buffer.alloc(wav.dataSize);
    const { bytesRead } = await handle.read(data, 0, wav.dataSize, wav.dataStart);
    if (bytesRead !== wav.dataSize) {
      return { fadeInSamples: 0, fadeOutSamples: 0 };
    }

    const sampleCount = Math.floor(data.length / bytesPerSample);
    let peak = 0;
    for (let index = 0; index < sampleCount; index += 1) {
      peak = Math.max(peak, Math.abs(data.readIntLE(index * bytesPerSample, bytesPerSample)));
    }
    if (peak === 0) return { fadeInSamples: 0, fadeOutSamples: 0 };

    const threshold = Math.max(1, peak * SILENCE_THRESHOLD_RATIO);
    let firstActive = 0;
    while (
      firstActive < sampleCount &&
      Math.abs(data.readIntLE(firstActive * bytesPerSample, bytesPerSample)) <= threshold
    ) {
      firstActive += 1;
    }
    let lastActive = sampleCount - 1;
    while (
      lastActive > firstActive &&
      Math.abs(data.readIntLE(lastActive * bytesPerSample, bytesPerSample)) <= threshold
    ) {
      lastActive -= 1;
    }
    if (firstActive >= lastActive) return { fadeInSamples: 0, fadeOutSamples: 0 };

    const requestedFadeSamples = Math.max(
      1,
      Math.round(
        (wav.sampleRate * (options.fadeMilliseconds ?? CHUNK_BOUNDARY_FADE_MILLISECONDS)) / 1000,
      ),
    );
    const activeSamples = lastActive - firstActive + 1;
    const maximumFadeSamples =
      options.fadeIn !== false && options.fadeOut !== false
        ? Math.max(1, Math.floor(activeSamples / 2))
        : activeSamples;
    const fadeInSamples = options.fadeIn === false
      ? 0
      : Math.min(requestedFadeSamples, maximumFadeSamples);
    const fadeOutSamples = options.fadeOut === false
      ? 0
      : Math.min(requestedFadeSamples, maximumFadeSamples);

    const fadeInEnd = firstActive + fadeInSamples;
    const fadeOutStart = lastActive - fadeOutSamples + 1;
    for (let index = firstActive; index <= lastActive; index += 1) {
      let gain = 1;
      if (fadeInSamples > 0 && index < fadeInEnd) {
        gain *= (index - firstActive + 1) / fadeInSamples;
      }
      if (fadeOutSamples > 0 && index >= fadeOutStart) {
        gain *= (lastActive - index + 1) / fadeOutSamples;
      }
      if (gain === 1) continue;

      const value = data.readIntLE(index * bytesPerSample, bytesPerSample) * gain;
      data.writeIntLE(
        Math.max(INT24_MIN, Math.min(INT24_MAX, Math.round(value))),
        index * bytesPerSample,
        bytesPerSample,
      );
    }

    await handle.write(data, 0, data.length, wav.dataStart);
    return { fadeInSamples, fadeOutSamples };
  } finally {
    await handle.close();
  }
}

// Peak-normalize a finished 24-bit master in place and apply tiny edge fades. Both operations are
// purely multiplicative, so inserted silence stays silent and no sample can exceed the target.
export async function normalizeMasterPeak(filePath: string) {
  const wav = await parsePcmWavFile(filePath);
  const bytesPerSample = wav.bitsPerSample / 8;
  if (bytesPerSample !== 3 || wav.dataSize === 0 || wav.dataSize > MASTER_MAX_DATA_BYTES) return;

  const handle = await fs.open(filePath, "r+");
  try {
    const data = Buffer.alloc(wav.dataSize);
    const { bytesRead } = await handle.read(data, 0, wav.dataSize, wav.dataStart);
    if (bytesRead !== wav.dataSize) return;

    const sampleCount = Math.floor(wav.dataSize / bytesPerSample);
    if (sampleCount === 0) return;

    let peak = 0;
    for (let i = 0; i < sampleCount; i += 1) {
      const magnitude = Math.abs(data.readIntLE(i * bytesPerSample, bytesPerSample));
      if (magnitude > peak) peak = magnitude;
    }
    if (peak === 0) return;

    const targetInt = Math.pow(10, MASTER_PEAK_TARGET_DBFS / 20) * INT24_MAX;
    const gain = Math.min(MASTER_MAX_GAIN, targetInt / peak);
    const fadeSamples = Math.min(
      Math.floor(sampleCount / 2),
      Math.round((wav.sampleRate * MASTER_FADE_MILLISECONDS) / 1000)
    );

    for (let i = 0; i < sampleCount; i += 1) {
      let value = data.readIntLE(i * bytesPerSample, bytesPerSample) * gain;
      if (fadeSamples > 0) {
        if (i < fadeSamples) value *= (i + 1) / fadeSamples;
        else if (i >= sampleCount - fadeSamples) value *= (sampleCount - i) / fadeSamples;
      }
      const clamped = Math.max(INT24_MIN, Math.min(INT24_MAX, Math.round(value)));
      data.writeIntLE(clamped, i * bytesPerSample, bytesPerSample);
    }

    await handle.write(data, 0, wav.dataSize, wav.dataStart);
  } finally {
    await handle.close();
  }
}

export async function validatePcm24MasterFile(filePath: string) {
  const wav = await parsePcmWavFile(filePath);

  if (
    wav.audioFormat !== PCM_AUDIO_FORMAT ||
    wav.sampleRate !== MASTER_SAMPLE_RATE ||
    wav.channels !== MASTER_CHANNELS ||
    wav.bitsPerSample !== MASTER_BITS_PER_SAMPLE
  ) {
    throw new Error("Generated WAV file does not match the PCM master format.");
  }
}

async function countDigitalSilenceSamples(
  wav: ParsedWavFile,
  edge: "start" | "end",
) {
  const bytesPerSample = wav.bitsPerSample / 8;
  if (bytesPerSample !== 3 || wav.dataSize === 0) return 0;

  const totalSamples = Math.floor(wav.dataSize / bytesPerSample);
  const scanSamples = Math.min(
    totalSamples,
    Math.round((wav.sampleRate * MAX_EDGE_SILENCE_SCAN_MILLISECONDS) / 1000),
  );
  const scanBytes = scanSamples * bytesPerSample;
  const position = edge === "start"
    ? wav.dataStart
    : wav.dataStart + wav.dataSize - scanBytes;
  const handle = await fs.open(wav.filePath, "r");

  try {
    const data = Buffer.alloc(scanBytes);
    const { bytesRead } = await handle.read(data, 0, scanBytes, position);
    if (bytesRead !== scanBytes) return 0;

    let silenceSamples = 0;
    if (edge === "start") {
      while (
        silenceSamples < scanSamples &&
        Math.abs(data.readIntLE(silenceSamples * bytesPerSample, bytesPerSample)) <=
          DIGITAL_SILENCE_SAMPLE_THRESHOLD
      ) {
        silenceSamples += 1;
      }
    } else {
      while (
        silenceSamples < scanSamples &&
        Math.abs(
          data.readIntLE((scanSamples - silenceSamples - 1) * bytesPerSample, bytesPerSample),
        ) <= DIGITAL_SILENCE_SAMPLE_THRESHOLD
      ) {
        silenceSamples += 1;
      }
    }
    return silenceSamples;
  } finally {
    await handle.close();
  }
}

export async function mergeWavFiles(
  filePaths: string[],
  outputFilePath: string,
  gapMilliseconds: number | number[] = 180,
) {
  if (filePaths.length === 0) {
    throw new Error("No audio chunks were generated.");
  }

  const wavFiles = await Promise.all(filePaths.map(parsePcmWavFile));
  const [first, ...rest] = wavFiles;

  for (const wav of rest) {
    if (
      wav.audioFormat !== first.audioFormat ||
      wav.channels !== first.channels ||
      wav.sampleRate !== first.sampleRate ||
      wav.byteRate !== first.byteRate ||
      wav.blockAlign !== first.blockAlign ||
      wav.bitsPerSample !== first.bitsPerSample
    ) {
      throw new Error("Generated WAV chunks have incompatible formats.");
    }
  }

  if (
    first.audioFormat !== PCM_AUDIO_FORMAT ||
    first.sampleRate !== MASTER_SAMPLE_RATE ||
    first.channels !== MASTER_CHANNELS ||
    first.bitsPerSample !== MASTER_BITS_PER_SAMPLE
  ) {
    throw new Error("Generated WAV chunks do not match the PCM master format.");
  }

  const edgeSilence = await Promise.all(
    wavFiles.map(async (wav) => ({
      leading: await countDigitalSilenceSamples(wav, "start"),
      trailing: await countDigitalSilenceSamples(wav, "end"),
    })),
  );
  const silenceSizes = filePaths.slice(0, -1).map((_, index) => {
    const milliseconds = Array.isArray(gapMilliseconds)
      ? (gapMilliseconds[index] ?? 120)
      : gapMilliseconds;
    const targetSamples = Math.round((first.sampleRate * milliseconds) / 1000);
    const existingDigitalSilence =
      edgeSilence[index].trailing + edgeSilence[index + 1].leading;
    return Math.max(0, targetSamples - existingDigitalSilence) * first.blockAlign;
  });
  const dataSize =
    wavFiles.reduce((sum, wav) => sum + wav.dataSize, 0) +
    silenceSizes.reduce((sum, size) => sum + size, 0);
  const output = createWriteStream(outputFilePath);

  try {
    await writePart(output, createPcmWavHeader(first, dataSize));

    for (const [index, wav] of wavFiles.entries()) {
      const input = createReadStream(wav.filePath, {
        start: wav.dataStart,
        end: wav.dataStart + wav.dataSize - 1,
      });

      for await (const part of input) {
        await writePart(output, Buffer.from(part));
      }

      const silenceSize = silenceSizes[index];
      if (silenceSize) {
        await writePart(output, Buffer.alloc(silenceSize));
      }
    }

    output.end();
    await once(output, "finish");
    await validatePcm24MasterFile(outputFilePath);
    return silenceSizes.map((size) => (size / first.byteRate) * 1000);
  } catch (error) {
    output.destroy();
    await fs.rm(outputFilePath, { force: true });
    throw error;
  }
}

export interface SpeechExcerpt {
  wav: Buffer;
  seconds: number;
  /** "whole": already short enough; "pause": cut in a natural pause; "hard": no pause, faded cut. */
  cut: "whole" | "pause" | "hard";
}

/**
 * The opening stretch of a PCM24 master as a clean reference clip: leading silence dropped, and -
 * when the speech runs longer than maxSeconds - cut in the middle of the latest pause (>= 150 ms)
 * that falls between minSeconds and maxSeconds, so no word is cut in half. With no such pause it
 * is cut at maxSeconds with a short fade.
 */
export function excerptPcm24Speech(
  buffer: Buffer,
  options: { maxSeconds?: number; minSeconds?: number } = {},
): SpeechExcerpt {
  const maxSeconds = options.maxSeconds ?? 20;
  const minSeconds = Math.min(options.minSeconds ?? 6, maxSeconds);
  const wav = parsePcmWavBuffer(buffer);
  if (wav.sampleRate !== MASTER_SAMPLE_RATE || wav.channels !== 1 || wav.bitsPerSample !== 24) {
    throw new Error("Generated WAV chunk does not match the PCM master format.");
  }
  const rate = wav.sampleRate;
  const [samples] = pcmWavToChannelData(wav);
  let peak = 0;
  for (const value of samples) peak = Math.max(peak, Math.abs(value));
  if (peak === 0) throw new Error("The source audio is silent.");

  // 20 ms frames: voiced when their RMS clears the same relative threshold trimSilenceEdges uses.
  const frame = Math.round(rate * 0.02);
  const threshold = peak * SILENCE_THRESHOLD_RATIO;
  const voiced: boolean[] = [];
  for (let start = 0; start < samples.length; start += frame) {
    let sum = 0;
    const end = Math.min(samples.length, start + frame);
    for (let index = start; index < end; index += 1) sum += samples[index] ** 2;
    voiced.push(Math.sqrt(sum / (end - start)) > threshold);
  }
  const firstVoiced = voiced.indexOf(true);
  const lastVoiced = voiced.lastIndexOf(true);
  const guard = Math.round((rate * SILENCE_GUARD_MILLISECONDS) / 1000);
  const begin = Math.max(0, firstVoiced * frame - guard);
  let end = Math.min(samples.length, (lastVoiced + 1) * frame + guard);
  let cut: SpeechExcerpt["cut"] = "whole";

  if ((end - begin) / rate > maxSeconds) {
    const minEnd = begin + minSeconds * rate;
    const maxEnd = begin + maxSeconds * rate;
    const minPauseFrames = Math.ceil(0.15 / 0.02);
    let best = -1;
    for (let index = firstVoiced, run = 0; index <= lastVoiced; index += 1) {
      if (!voiced[index]) {
        run += 1;
        continue;
      }
      if (run >= minPauseFrames) {
        const middle = Math.round((index - run / 2) * frame);
        if (middle >= minEnd && middle <= maxEnd) best = middle;
      }
      run = 0;
    }
    if (best > 0) {
      end = best;
      cut = "pause";
    } else {
      end = Math.round(maxEnd);
      cut = "hard";
    }
  }

  const excerpt = samples.slice(begin, end);
  // Short fades so the clip neither starts nor ends on a discontinuity.
  const fade = Math.min(Math.round(rate * (cut === "hard" ? 0.03 : 0.005)), Math.floor(excerpt.length / 2));
  for (let index = 0; index < fade; index += 1) {
    const gain = index / fade;
    excerpt[index] *= gain;
    excerpt[excerpt.length - 1 - index] *= gain;
  }
  return { wav: encodePcm24Wav([excerpt], rate), seconds: excerpt.length / rate, cut };
}
