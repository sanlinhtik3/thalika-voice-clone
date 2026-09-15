import fs from "node:fs/promises";
import { ensureDataDirs, idStamp, localIsoString, readMarkdownFiles, safeJoin, jobsDir, outputsDir } from "../file-utils";
import { parseMarkdown, serializeMarkdown, toNumber } from "../markdown-utils";
import type { AudiobookChapterMarker, JobRecord, JobStatus, OutputFormat, ProductionMode, VoiceEmotion } from "../types";
import { deleteListeningReview, readListeningReview } from "./listening-review-store";
import { deleteSegmentDir, stemForJob, stemFromMasterFile } from "./segment-store";

export function createJobId() {
  return `job_${idStamp()}`;
}

export async function saveJob(record: Omit<JobRecord, "createdAt"> & { createdAt?: string }) {
  await ensureDataDirs();
  const job: JobRecord = {
    ...record,
    createdAt: record.createdAt || localIsoString()
  };
  const markdown = serializeMarkdown(
    {
      id: job.id,
      scriptId: job.scriptId,
      title: job.title,
      provider: job.provider,
      format: job.format,
      speed: job.speed,
      emotion: job.emotion,
      status: job.status,
      audioFile: job.audioFile,
      rawAudioFile: job.rawAudioFile,
      error: job.error,
      completedChunks: job.completedChunks,
      totalChunks: job.totalChunks,
      progressMessage: job.progressMessage,
      voiceProfileId: job.voiceProfileId,
      normalizationChanges: job.normalizationChanges,
      referenceQualityScore: job.referenceQualityScore,
      referenceTranscriptUsed: job.referenceTranscriptUsed,
      productionMode: job.productionMode,
      npcCharacterId: job.npcCharacterId,
      npcLineId: job.npcLineId,
      audiobookManifestFile: job.audiobookManifestFile,
      audiobookChapters: job.audiobookChapters?.length
        ? JSON.stringify(job.audiobookChapters)
        : undefined,
      createdAt: job.createdAt
    },
    job.content
  );

  // Atomic write. A progress save fires on every chunk while the client polls this same file, and
  // a plain writeFile truncates first - a poll landing in that window read a torn record. Write to
  // a unique temp file, then rename (atomic on the same filesystem) so readers see whole records.
  const jobPath = safeJoin(jobsDir, `${job.id}.md`);
  const temporaryPath = `${jobPath}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    await fs.writeFile(temporaryPath, markdown, "utf8");
    await fs.rename(temporaryPath, jobPath);
  } catch (error) {
    await fs.rm(temporaryPath, { force: true });
    throw error;
  }
  return job;
}

function parseAudiobookChapters(value: string | undefined): AudiobookChapterMarker[] | undefined {
  if (!value) return undefined;
  try {
    const parsed = JSON.parse(value) as AudiobookChapterMarker[];
    if (!Array.isArray(parsed)) return undefined;
    return parsed.filter(
      (chapter) =>
        Number.isInteger(chapter.index) &&
        typeof chapter.title === "string" &&
        Number.isFinite(chapter.startSeconds) &&
        Number.isFinite(chapter.endSeconds) &&
        Number.isFinite(chapter.durationSeconds) &&
        Number.isInteger(chapter.chunkCount),
    );
  } catch {
    return undefined;
  }
}

// A record is only "completed" when it says so. An unreadable/torn frontmatter used to fall through
// to "completed", which surfaced an in-flight job as finished-with-no-audio.
function parseJobStatus(value: string | undefined): JobStatus {
  return value === "completed" || value === "failed" || value === "cancelled" || value === "generating"
    ? value
    : "failed";
}

function jobFromMarkdown(content: string, fallbackId = ""): JobRecord {
  const parsed = parseMarkdown(content);
  return {
    id: parsed.frontmatter.id || fallbackId,
    scriptId: parsed.frontmatter.scriptId || "",
    title: parsed.frontmatter.title || "Untitled Script",
    provider: parsed.frontmatter.provider || "unknown",
    format: (parsed.frontmatter.format || "wav") as OutputFormat,
    speed: toNumber(parsed.frontmatter.speed, 1),
    emotion: (parsed.frontmatter.emotion || "neutral") as VoiceEmotion,
    status: parseJobStatus(parsed.frontmatter.status),
    audioFile: parsed.frontmatter.audioFile,
    rawAudioFile: parsed.frontmatter.rawAudioFile,
    error: parsed.frontmatter.error,
    completedChunks: toNumber(parsed.frontmatter.completedChunks, 0),
    totalChunks: toNumber(parsed.frontmatter.totalChunks, 0),
    progressMessage: parsed.frontmatter.progressMessage,
    voiceProfileId: parsed.frontmatter.voiceProfileId,
    normalizationChanges: toNumber(parsed.frontmatter.normalizationChanges, 0),
    referenceQualityScore: toNumber(parsed.frontmatter.referenceQualityScore, 0),
    referenceTranscriptUsed: parsed.frontmatter.referenceTranscriptUsed === "true",
    productionMode: (parsed.frontmatter.productionMode || "voice_over") as ProductionMode,
    npcCharacterId: parsed.frontmatter.npcCharacterId,
    npcLineId: parsed.frontmatter.npcLineId,
    audiobookManifestFile: parsed.frontmatter.audiobookManifestFile,
    audiobookChapters: parseAudiobookChapters(parsed.frontmatter.audiobookChapters),
    createdAt: parsed.frontmatter.createdAt || "",
    content: parsed.body
  } satisfies JobRecord;
}

/** Cheap existence probe, so a background loop never recreates a record the user deleted. */
export async function jobExists(jobId: string) {
  if (!/^job_[a-zA-Z0-9_-]+$/.test(jobId)) return false;
  try {
    await fs.access(safeJoin(jobsDir, `${jobId}.md`));
    return true;
  } catch {
    return false;
  }
}

export async function getJob(jobId: string): Promise<JobRecord | undefined> {
  if (!/^job_[a-zA-Z0-9_-]+$/.test(jobId)) return undefined;
  try {
    const content = await fs.readFile(safeJoin(jobsDir, `${jobId}.md`), "utf8");
    const job = jobFromMarkdown(content, jobId);
    return { ...job, review: await readListeningReview(job.id) };
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
}

/**
 * One page of history, newest first, plus the total count.
 *
 * The History page used to ask for a fixed 20 and nothing more, so with 77 jobs on disk the older 57 -
 * and their audio - could be neither seen nor deleted from the app. Sorting needs every record's
 * createdAt, so all records are parsed (a few ms even for hundreds); only the returned page is
 * enriched with its review.
 */
export async function listJobs(limit = 20) {
  const files = await readMarkdownFiles(jobsDir);
  const all = files
    .map(({ content }) => jobFromMarkdown(content))
    .filter((job) => job.id)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const page = await Promise.all(
    all.slice(0, limit).map(async (job) => ({ ...job, review: await readListeningReview(job.id) })),
  );
  return { jobs: page, total: all.length, all };
}

async function pathBytes(target: string): Promise<number> {
  try {
    const stat = await fs.stat(target);
    if (!stat.isDirectory()) return stat.size;
    const entries = await fs.readdir(target);
    const sizes = await Promise.all(entries.map((entry) => pathBytes(`${target}/${entry}`)));
    return sizes.reduce((sum, size) => sum + size, 0);
  } catch {
    return 0;
  }
}

/**
 * Disk used by one job: its master, raw A/B copy, chapter manifest and segment/checkpoint sidecar.
 * Every one of these is removed by deleteJob, so this is exactly what deleting the job gives back.
 */
export async function jobStorageBytes(job: Pick<JobRecord, "id" | "audioFile" | "rawAudioFile" | "audiobookManifestFile">) {
  const files = [job.audioFile, job.rawAudioFile, job.audiobookManifestFile].filter(Boolean) as string[];
  const sidecars = new Set([`${stemForJob(job.id)}.segments`]);
  if (job.audioFile) sidecars.add(`${stemFromMasterFile(job.audioFile)}.segments`);
  const targets: string[] = [];
  for (const name of [...files, ...sidecars]) {
    try {
      targets.push(safeJoin(outputsDir, name));
    } catch {
      // a malformed legacy name cannot be ours to count
    }
  }
  const sizes = await Promise.all(targets.map(pathBytes));
  return sizes.reduce((sum, size) => sum + size, 0);
}

export async function deleteJob(jobId: string) {
  await ensureDataDirs();

  if (!/^job_[a-zA-Z0-9_-]+$/.test(jobId)) {
    throw new Error("Invalid job id");
  }

  const jobFilePath = safeJoin(jobsDir, `${jobId}.md`);
  const markdown = await fs.readFile(jobFilePath, "utf8");
  const parsed = parseMarkdown(markdown);
  const audioFile = parsed.frontmatter.audioFile;
  const rawAudioFile = parsed.frontmatter.rawAudioFile;
  const audiobookManifestFile = parsed.frontmatter.audiobookManifestFile;

  await fs.unlink(jobFilePath);
  await deleteListeningReview(jobId);

  // Best-effort: resolve defensively (a malformed legacy filename would make safeJoin throw) and
  // ignore ENOENT, so a missing/odd audio reference can't fail the delete after the record is gone.
  const deleteOutput = async (filename: string | undefined) => {
    if (!filename) return false;
    let outputPath: string | undefined;
    try {
      outputPath = safeJoin(outputsDir, filename);
    } catch {
      return false;
    }
    try {
      await fs.unlink(outputPath);
      return true;
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
        throw error;
      }
      return false;
    }
  };

  // The sidecar directory of stored takes belongs to this job; it must go with it. A failed or
  // stopped job has no audio file but may still hold a resumable checkpoint named after the job.
  if (audioFile) await deleteSegmentDir(stemFromMasterFile(audioFile));
  await deleteSegmentDir(stemForJob(jobId));
  const audioDeleted = await deleteOutput(audioFile);
  await deleteOutput(rawAudioFile);
  await deleteOutput(audiobookManifestFile);

  return {
    jobId,
    audioFile,
    audioDeleted
  };
}
