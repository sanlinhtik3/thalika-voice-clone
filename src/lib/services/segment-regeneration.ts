import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { measurePcm24Chunk } from "../audio-utils";
import { masterSpeechChunks } from "../audio-mastering";
import { outputsDir, safeJoin } from "../file-utils";
import { renderSegmentAudio } from "../providers/voxcpm2-provider";
import { appendGenerationLog } from "../storage/generation-log";
import { getJob } from "../storage/job-store";
import {
  readSegmentManifest,
  segmentDirPath,
  stemFromMasterFile,
  writeSegmentManifest,
  type SegmentManifest,
} from "../storage/segment-store";

export class SegmentRegenerationError extends Error {}

// Re-mastering rewrites the master file and every stored take, so two redos on the same generation
// must not interleave. One in-flight redo per generation, same process as the job loop.
const inFlight = new Set<string>();

function mimeTypeForFile(filename: string) {
  const extension = path.extname(filename).toLowerCase();
  if (extension === ".mp3") return "audio/mpeg";
  if (extension === ".m4a" || extension === ".mp4") return "audio/mp4";
  return "audio/wav";
}

export async function listJobSegments(jobId: string) {
  const job = await getJob(jobId);
  if (!job?.audioFile) return undefined;
  const manifest = await readSegmentManifest(stemFromMasterFile(job.audioFile));
  if (!manifest) return undefined;
  return {
    jobId,
    masterFile: manifest.masterFile,
    canRegenerate: Boolean(manifest.voice.referenceFile || manifest.voice.voiceDescription),
    segments: manifest.segments.map((segment) => ({
      index: segment.index,
      text: segment.text,
      durationSeconds: segment.durationSeconds,
      regeneratedCount: segment.regeneratedCount || 0,
      audioUrl: `/api/history/${jobId}/segments/${segment.index}/audio`,
    })),
  };
}

export async function readSegmentTake(jobId: string, index: number) {
  const job = await getJob(jobId);
  if (!job?.audioFile) return undefined;
  const stem = stemFromMasterFile(job.audioFile);
  const manifest = await readSegmentManifest(stem);
  const segment = manifest?.segments.find((item) => item.index === index);
  if (!manifest || !segment) return undefined;
  try {
    return await fs.readFile(path.join(segmentDirPath(stem), segment.rawFile));
  } catch {
    return undefined;
  }
}

async function loadReferencePayload(manifest: SegmentManifest, stem: string) {
  if (!manifest.voice.referenceFile) return undefined;
  const bytes = await fs.readFile(path.join(segmentDirPath(stem), manifest.voice.referenceFile));
  const mimeType = manifest.voice.referenceMimeType || mimeTypeForFile(manifest.voice.referenceFile);
  return {
    dataUrl: `data:${mimeType};base64,${bytes.toString("base64")}`,
    filename: manifest.voice.referenceFilename || manifest.voice.referenceFile,
    mimeType,
    size: bytes.length,
  };
}

/**
 * Re-renders a single segment with a fresh seed and rebuilds the master around it.
 *
 * The rebuild always starts from the stored unprocessed takes and re-runs the whole mastering
 * chain, so trimming, level matching and boundary fades are applied exactly once however many
 * times a segment has been redone - and the neighbouring segments are re-levelled against the new
 * take rather than left matched to the one it replaced.
 */
export async function regenerateSegment(jobId: string, index: number) {
  const job = await getJob(jobId);
  if (!job?.audioFile) throw new SegmentRegenerationError("This history item has no audio to rebuild.");

  const stem = stemFromMasterFile(job.audioFile);
  const manifest = await readSegmentManifest(stem);
  if (!manifest) {
    throw new SegmentRegenerationError(
      "The per-segment takes for this generation are no longer on disk. Generate it again to enable segment redo.",
    );
  }
  const segment = manifest.segments.find((item) => item.index === index);
  if (!segment) throw new SegmentRegenerationError("That segment does not exist in this generation.");
  if (!manifest.voice.referenceFile && !manifest.voice.voiceDescription) {
    throw new SegmentRegenerationError("This generation did not store a voice source, so it cannot be re-rendered.");
  }
  if (inFlight.has(stem)) throw new SegmentRegenerationError("Another segment of this generation is already being redone.");

  inFlight.add(stem);
  const workingDir = await fs.mkdtemp(path.join(os.tmpdir(), "thalika-segment-"));
  try {
    const referenceAudio = await loadReferencePayload(manifest, stem);
    // A new seed is the whole point: the same seed would reproduce the take the user rejected.
    const nextSeed = (segment.seed + 104_729 * ((segment.regeneratedCount || 0) + 1)) & 0x7fffffff;
    await appendGenerationLog("segment_regeneration_started", { jobId, segment: index, seed: nextSeed });

    const rendered = await renderSegmentAudio({
      jobId,
      text: segment.text,
      seed: nextSeed,
      referenceAudio,
      voiceDescription: manifest.voice.voiceDescription,
      productionMode: manifest.voice.productionMode as never,
      cloneMode: manifest.voice.cloneMode as never,
      cloneStrength: manifest.voice.cloneStrength,
      inferenceTimesteps: manifest.voice.inferenceTimesteps,
      normalizeText: manifest.voice.normalizeText,
      denoiseReference: manifest.voice.denoiseReference,
    });

    // Only commit the new take once it has rendered, so a failed redo leaves the master untouched.
    const directory = segmentDirPath(stem);
    await fs.writeFile(path.join(directory, segment.rawFile), rendered.wav);

    // Re-master from COPIES: masterSpeechChunks edits its inputs in place, and the stored takes
    // must stay unprocessed for the next redo.
    const workingPaths: string[] = [];
    for (const item of manifest.segments) {
      const workingPath = path.join(workingDir, item.rawFile);
      await fs.copyFile(path.join(directory, item.rawFile), workingPath);
      workingPaths.push(workingPath);
    }
    const report = await masterSpeechChunks(
      workingPaths,
      manifest.segments.map((item) => ({ text: item.text, pauseAfterMs: item.pauseAfterMs })),
      safeJoin(outputsDir, manifest.masterFile),
    );

    segment.seed = nextSeed;
    segment.regeneratedCount = (segment.regeneratedCount || 0) + 1;
    segment.durationSeconds = measurePcm24Chunk(rendered.wav).durationSeconds;
    await writeSegmentManifest(manifest);
    await appendGenerationLog("segment_regeneration_completed", {
      jobId,
      segment: index,
      seconds: segment.durationSeconds.toFixed(2),
      masteredSeconds: report.masteredChunkDurationsSeconds.reduce((sum, value) => sum + value, 0).toFixed(2),
    });

    return { jobId, index, durationSeconds: segment.durationSeconds, regeneratedCount: segment.regeneratedCount };
  } catch (error) {
    await appendGenerationLog("segment_regeneration_failed", {
      jobId,
      segment: index,
      error: error instanceof Error ? `${error.name}: ${error.message}` : "unknown",
    });
    throw error;
  } finally {
    inFlight.delete(stem);
    await fs.rm(workingDir, { recursive: true, force: true });
  }
}
