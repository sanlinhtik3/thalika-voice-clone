import fs from "node:fs/promises";
import {
  getPunctuationAwarePauseMilliseconds,
  matchPcm24ChunkLoudness,
  measurePcm24Chunk,
  mergeWavFiles,
  normalizeMasterPeak,
  smoothPcm24ChunkBoundaries,
  trimSilenceEdges,
} from "./audio-utils";

export interface MasteringChunk {
  text: string;
  pauseAfterMs: number;
}

export interface MasteringReport {
  targetPauses: number[];
  insertedPauses: number[];
  loudnessAdjustments: number[];
  boundaryFades: { fadeInSamples: number; fadeOutSamples: number }[];
  masteredChunkDurationsSeconds: number[];
}

/**
 * Turns a list of per-chunk PCM24 files into one mastered master file.
 *
 * The chunk files are modified IN PLACE (trim, level, fade), so callers that need to keep the
 * unprocessed takes - segment regeneration re-masters from the originals every time, otherwise
 * gain and fades would compound on each pass - must hand over copies.
 *
 * Extracted from the provider so a single-segment redo runs the exact same chain as the original
 * generation, rather than a second implementation that drifts from it.
 */
/** Inter-chunk pause targets: the planned pause, or the punctuation minimum if that is longer. */
export function targetPausesFor(chunks: MasteringChunk[]) {
  return chunks
    .slice(0, -1)
    .map((chunk) => Math.max(chunk.pauseAfterMs, getPunctuationAwarePauseMilliseconds(chunk.text)));
}

export async function masterSpeechChunks(
  chunkPaths: string[],
  chunks: MasteringChunk[],
  outputFilePath: string,
): Promise<MasteringReport> {
  const targetPauses = targetPausesFor(chunks);

  // Trim each chunk's edge silence, then merge so the only inter-chunk gap is the controlled
  // punctuation pause (steadier rhythm), then master (peak-normalize + edge fades).
  for (const chunkPath of chunkPaths) {
    await trimSilenceEdges(chunkPath);
  }
  const loudnessAdjustments = await matchPcm24ChunkLoudness(chunkPaths);
  const boundaryFades = await Promise.all(
    chunkPaths.map((chunkPath, index) =>
      smoothPcm24ChunkBoundaries(chunkPath, {
        fadeIn: index > 0,
        fadeOut: index < chunkPaths.length - 1,
      }),
    ),
  );
  const masteredChunkDurationsSeconds = await Promise.all(
    chunkPaths.map(async (chunkPath) => measurePcm24Chunk(await fs.readFile(chunkPath)).durationSeconds),
  );
  const insertedPauses = await mergeWavFiles(chunkPaths, outputFilePath, targetPauses);
  await normalizeMasterPeak(outputFilePath);

  return {
    targetPauses,
    insertedPauses,
    loudnessAdjustments,
    boundaryFades,
    masteredChunkDurationsSeconds,
  };
}
