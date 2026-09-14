import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { measurePcm24Chunk, mergeWavFiles } from "../audio-utils";
import { REMOTE_TTS_CHUNK_POLICY } from "../script-limits";
import { audibleConsistencyFlags, buildVoiceTakeStats } from "../voice-consistency";
import { masterSpeechChunks, targetPausesFor } from "../audio-mastering";
import { buildAudiobookChapterMarkers, buildAudiobookManifest, type AudiobookSpeechChunk } from "../audiobook";
import { outputsDir, safeJoin } from "../file-utils";
import { renderSegmentAudio } from "../providers/voxcpm2-provider";
import { appendGenerationLog } from "../storage/generation-log";
import { getJob, saveJob } from "../storage/job-store";
import { deleteListeningReview } from "../storage/listening-review-store";
import {
  readCheckpointReference,
  readSegmentManifest,
  segmentDirPath,
  stemFromMasterFile,
  writeSegmentManifest,
  type SegmentManifest,
} from "../storage/segment-store";

export class SegmentRegenerationError extends Error {}

// Re-mastering rewrites the master file and every stored take, so two redos on the same generation
// must not interleave. One in-flight redo per generation, same process as the job loop. On globalThis
// so a dev hot reload cannot drop the lock while a redo is mid-rebuild.
const registry = globalThis as typeof globalThis & { __thalikaSegmentRedos?: Set<string> };
const inFlight = (registry.__thalikaSegmentRedos ??= new Set<string>());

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
      flags: segment.flags || [],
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

type MasteringResult = Awaited<ReturnType<typeof masterSpeechChunks>>;
type HistoryJob = NonNullable<Awaited<ReturnType<typeof getJob>>>;

/**
 * A redo changes one segment's length and content, which invalidates three things derived from the
 * old master: audiobook chapter markers (every marker after the segment shifts), the raw un-mastered
 * A/B copy, and any listening review (its score and approval describe audio that no longer exists).
 */
async function rebuildDerivedArtifacts(
  job: HistoryJob,
  manifest: SegmentManifest,
  report: MasteringResult,
  directory: string,
) {
  let chaptersRebuilt = false;
  const hasChapters = manifest.segments.every((item) => item.chapterIndex !== undefined);
  if (job.audiobookManifestFile && hasChapters) {
    const chunks: AudiobookSpeechChunk[] = manifest.segments.map((item) => ({
      text: item.text,
      pauseAfterMs: item.pauseAfterMs,
      paragraphIndex: item.paragraphIndex ?? 0,
      chapterIndex: item.chapterIndex!,
      chapterTitle: item.chapterTitle || "",
      chapterChunkIndex: item.chapterChunkIndex ?? 0,
      chapterChunkCount: item.chapterChunkCount ?? 1,
    }));
    const chapters = buildAudiobookChapterMarkers(chunks, report.masteredChunkDurationsSeconds, report.insertedPauses);
    await fs.writeFile(
      safeJoin(outputsDir, job.audiobookManifestFile),
      JSON.stringify(
        buildAudiobookManifest({
          title: manifest.title,
          masterFile: manifest.masterFile,
          narrateChapterTitles: manifest.voice.narrateChapterTitles ?? true,
          chapters,
        }),
        null,
        2,
      ),
      "utf8",
    );
    const { review: _review, ...record } = job;
    await saveJob({ ...record, audiobookChapters: chapters });
    chaptersRebuilt = true;
  }

  let rawRebuilt = false;
  if (job.rawAudioFile) {
    // The raw copy is the same takes, merged with the same gaps, with no mastering at all.
    await mergeWavFiles(
      manifest.segments.map((item) => path.join(directory, item.rawFile)),
      safeJoin(outputsDir, job.rawAudioFile),
      targetPausesFor(manifest.segments),
    );
    rawRebuilt = true;
  }

  const reviewCleared = Boolean(job.review);
  if (reviewCleared) await deleteListeningReview(job.id);

  return { chaptersRebuilt, rawRebuilt, reviewCleared };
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
    const referenceAudio = await readCheckpointReference(manifest);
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

    // Judge the new take the way the original run judged every take: against the voice the other
    // segments establish. A redo that fixed the problem clears its flag; one that did not says so.
    const others = [];
    for (const item of manifest.segments) {
      if (item.index === index) continue;
      others.push(buildVoiceTakeStats(item.text, measurePcm24Chunk(await fs.readFile(path.join(directory, item.rawFile)))));
    }
    const flags = audibleConsistencyFlags(buildVoiceTakeStats(segment.text, measurePcm24Chunk(rendered.wav)), {
      accepted: others,
      targetSpeechUnitsPerSecond: REMOTE_TTS_CHUNK_POLICY.estimatedActiveSpeechGraphemesPerSecond,
    });

    segment.seed = nextSeed;
    segment.regeneratedCount = (segment.regeneratedCount || 0) + 1;
    segment.durationSeconds = measurePcm24Chunk(rendered.wav).durationSeconds;
    if (flags.length) segment.flags = flags;
    else delete segment.flags;
    await writeSegmentManifest(manifest);

    // Everything derived from the master's timeline or content is now stale; rebuild or drop it.
    const derived = await rebuildDerivedArtifacts(job, manifest, report, directory);
    await appendGenerationLog("segment_regeneration_completed", {
      jobId,
      segment: index,
      seconds: segment.durationSeconds.toFixed(2),
      masteredSeconds: report.masteredChunkDurationsSeconds.reduce((sum, value) => sum + value, 0).toFixed(2),
    });

    return {
      jobId,
      index,
      durationSeconds: segment.durationSeconds,
      regeneratedCount: segment.regeneratedCount,
      flags: segment.flags || [],
      ...derived,
    };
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

/** How many segments of a finished generation still stand out - for badges, without listing them. */
export async function flaggedSegmentCount(audioFile: string | undefined) {
  if (!audioFile) return 0;
  const manifest = await readSegmentManifest(stemFromMasterFile(audioFile));
  return manifest?.segments.filter((segment) => segment.flags?.length).length ?? 0;
}
