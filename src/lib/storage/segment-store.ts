import fs from "node:fs/promises";
import path from "node:path";
import { outputsDir, safeJoin } from "../file-utils";

export interface StoredSegment {
  index: number;
  text: string;
  pauseAfterMs: number;
  seed: number;
  rawFile: string;
  durationSeconds: number;
  regeneratedCount?: number;
  /**
   * Why this take still stands out from the rest after the automatic retries ("about 40% faster",
   * "4 dB quieter", "higher pitch"). Empty or absent when it is consistent. Shown next to the
   * segment's Redo button - before, these warnings only ever reached the log file.
   */
  flags?: string[];
  paragraphIndex?: number;
  // Audiobook chapter identity. A redo changes this segment's length, which shifts every chapter
  // marker after it, so the markers are rebuilt from these after each rebuild of the master.
  chapterIndex?: number;
  chapterTitle?: string;
  chapterChunkIndex?: number;
  chapterChunkCount?: number;
}

export interface PlannedSegment {
  text: string;
  pauseAfterMs: number;
}

export interface SegmentManifest {
  version: 1;
  /**
   * "in_progress" while chunks are still being rendered - every accepted take is checkpointed here
   * as it lands, so a crash, restart or Stop at chunk 20 of 24 keeps the first 19 and the job can
   * resume from chunk 20. "complete" once the master has been built.
   */
  status?: "in_progress" | "complete";
  stem: string;
  jobId: string;
  masterFile: string;
  /** The full chunk plan, so a resume can prove it is continuing the same generation. */
  plan?: PlannedSegment[];
  /** The effective (normalized, approved) script and job-level settings a resume needs. */
  script?: string;
  productionMode?: string;
  consistencySeed?: number;
  title?: string;
  createdAt: string;
  /** Everything needed to render ONE chunk again exactly as it was rendered the first time. */
  voice: {
    referenceFile?: string;
    referenceFilename?: string;
    referenceMimeType?: string;
    voiceDescription?: string;
    productionMode?: string;
    cloneMode?: string;
    cloneStrength?: number;
    inferenceTimesteps?: number;
    normalizeText?: boolean;
    denoiseReference?: boolean;
    narrateChapterTitles?: boolean;
  };
  segments: StoredSegment[];
}

/**
 * Per-generation sidecar directory holding the UNPROCESSED take of every chunk plus the reference
 * clip. Regeneration re-runs one chunk and re-masters from these originals, so mastering is applied
 * exactly once no matter how many times a segment is redone.
 */
export function segmentDirName(stem: string) {
  return `${stem}.segments`;
}

export function segmentDirPath(stem: string) {
  return safeJoin(outputsDir, segmentDirName(stem));
}

function manifestPath(stem: string) {
  return path.join(segmentDirPath(stem), "manifest.json");
}

export async function writeSegmentManifest(manifest: SegmentManifest) {
  const directory = segmentDirPath(manifest.stem);
  await fs.mkdir(directory, { recursive: true });
  const temporaryPath = `${manifestPath(manifest.stem)}.tmp`;
  await fs.writeFile(temporaryPath, JSON.stringify(manifest, null, 2), "utf8");
  await fs.rename(temporaryPath, manifestPath(manifest.stem));
}

export async function readSegmentManifest(stem: string): Promise<SegmentManifest | undefined> {
  try {
    const parsed = JSON.parse(await fs.readFile(manifestPath(stem), "utf8")) as SegmentManifest;
    return parsed.version === 1 && Array.isArray(parsed.segments) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export async function deleteSegmentDir(stem: string) {
  try {
    await fs.rm(segmentDirPath(stem), { recursive: true, force: true });
  } catch {
    // A malformed stem cannot resolve; nothing to remove.
  }
}

/** Every generation's files are named after its job, so a failed job can find its checkpoint. */
export function stemForJob(jobId: string) {
  return `voice_${jobId.replace(/^job_/, "")}`;
}

/** Master filename -> its stem, so a job record alone is enough to find its segments. */
export function stemFromMasterFile(masterFile: string) {
  return masterFile.replace(/\.wav$/i, "");
}

// Raw takes are roughly as large as the master itself, so keeping them for every job forever would
// double this directory. Segments are a "fix the take I just heard" tool, so keep the newest few.
const DEFAULT_RETENTION = 10;

export function segmentRetention() {
  const parsed = Number(process.env.THALIKA_SEGMENT_RETENTION);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_RETENTION;
}

/**
 * Drops the oldest sidecar directories beyond the retention limit. Best-effort.
 *
 * `directory` exists so this can be exercised against a scratch folder; production always prunes
 * the real outputs directory.
 */
export async function pruneSegmentDirs(keep = segmentRetention(), directory = outputsDir) {
  try {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    const directories = entries
      .filter((entry) => entry.isDirectory() && entry.name.endsWith(".segments"))
      .map((entry) => entry.name)
      .sort(); // stems are timestamp-prefixed, so lexical order is chronological
    const removable = directories.slice(0, Math.max(0, directories.length - keep));
    for (const name of removable) {
      await fs.rm(path.join(directory, name), { recursive: true, force: true });
    }
    return removable;
  } catch {
    return [];
  }
}

function mimeTypeForFile(filename: string) {
  const extension = path.extname(filename).toLowerCase();
  if (extension === ".mp3") return "audio/mpeg";
  if (extension === ".m4a" || extension === ".mp4") return "audio/mp4";
  return "audio/wav";
}

/** The reference clip a checkpoint was rendered with, as the payload the provider expects. */
export async function readCheckpointReference(manifest: SegmentManifest) {
  if (!manifest.voice.referenceFile) return undefined;
  const bytes = await fs.readFile(path.join(segmentDirPath(manifest.stem), manifest.voice.referenceFile));
  const mimeType = manifest.voice.referenceMimeType || mimeTypeForFile(manifest.voice.referenceFile);
  return {
    dataUrl: `data:${mimeType};base64,${bytes.toString("base64")}`,
    filename: manifest.voice.referenceFilename || manifest.voice.referenceFile,
    mimeType,
    size: bytes.length,
  };
}
