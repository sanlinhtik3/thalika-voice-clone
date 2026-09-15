import fs from "node:fs/promises";
import { localIsoString, outputsDir, safeJoin } from "@/lib/file-utils";
import { deleteSegmentDir, readCheckpointReference, readSegmentManifest, stemForJob, stemFromMasterFile } from "@/lib/storage/segment-store";
import { detectScriptLanguage } from "@/lib/language-utils";
import { normalizeBurmeseScript } from "@/lib/burmese-normalizer";
import { burmeseApprovalSatisfied } from "@/lib/burmese-approval";
import { preflightProvider } from "@/lib/provider-capabilities";
import { getProvider } from "@/lib/providers";
import { RemoteProviderError } from "@/lib/providers/hf-utils";
import { createJobId, getJob, jobExists, saveJob } from "@/lib/storage/job-store";
import { saveScript } from "@/lib/storage/script-store";
import { getNpcVoiceAnchor } from "@/lib/storage/npc-character-store";
import { getVoiceProfile } from "@/lib/storage/voice-profile-store";
import { isCancellation, isGenerationRunning, registerGeneration, releaseGeneration } from "./generation-control";
import type { GenerateVoiceRequest, GenerateVoiceResult, JobRecord, ProviderPreflightResult } from "@/lib/types";

/**
 * The request itself needs fixing before it can run (an unapproved pronunciation, a blocked
 * reference). These used to be thrown as RemoteProviderError and reached the client as HTTP 500,
 * as if the server had failed; they are the caller's to correct, so the route answers 422.
 */
export class GenerationRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GenerationRequestError";
  }
}

export class ProviderPreflightError extends Error {
  constructor(public preflight: ProviderPreflightResult) {
    super(preflight.message);
    this.name = "ProviderPreflightError";
  }
}

export interface GenerationStarted {
  jobId: string;
  scriptId: string;
  status: "generating";
  provider: GenerateVoiceRequest["provider"];
  format: GenerateVoiceRequest["format"];
  createdAt: string;
}

function providerErrorMessage(error: unknown) {
  if (error instanceof RemoteProviderError) return error.publicMessage;
  if (error instanceof Error) return error.message;
  return "Audio generation failed";
}

function formatJobContent(providerName: string, audio: GenerateVoiceResult) {
  const metadata = audio.metadata ? `\nMetadata: ${JSON.stringify(audio.metadata)}` : "";
  const audiobook = audio.audiobookManifestFile
    ? `\nAudiobook manifest: ${audio.audiobookManifestFile}`
    : "";
  return `Generated voice metadata.\n\nProvider: ${providerName}\nFormat: ${audio.format}\nAudio file: ${audio.filename}${audiobook}${metadata}`;
}

// The job fields shared across every save for one generation; status/content are added per save.
type BaseJob = Omit<JobRecord, "status" | "content" | "createdAt"> & { createdAt: string };

type GenerationContext = {
  baseJob: BaseJob;
  effectiveInput: GenerateVoiceRequest;
  scriptId: string;
  title: string;
  signal: AbortSignal;
};

async function discardGeneratedOutput(audio: GenerateVoiceResult) {
  const files = [audio.filename, audio.rawAudioFile, audio.audiobookManifestFile].filter(Boolean) as string[];
  for (const file of files) {
    await fs.rm(safeJoin(outputsDir, file), { force: true }).catch(() => undefined);
  }
  await deleteSegmentDir(stemFromMasterFile(audio.filename));
}

/**
 * A "generating" record with no live loop behind it is an orphan: the process that ran it exited
 * (restart, crash, closed desktop app). Nothing will ever finish it, and the studio's resume logic
 * would otherwise sit polling it for 40 minutes. Reads settle it to "failed" with the reason.
 */
export async function reconcileJob<T extends JobRecord>(job: T): Promise<T> {
  if (job.status !== "generating" || isGenerationRunning(job.id)) return job;
  const settled = {
    ...job,
    status: "failed" as const,
    error: "Interrupted: the app stopped while this was generating. Generate it again.",
    content: "Generation was interrupted before audio output was created."
  };
  const { review: _review, ...record } = settled;
  await saveJob(record).catch(() => undefined);
  return settled;
}

// Runs the long multi-chunk generation in the background after the request has returned the
// jobId. Progress is written to the job record (polled by the client); it never throws — any
// failure is recorded on the job so a long script can't surface as a dropped HTTP request.
async function runGeneration({ baseJob, effectiveInput, scriptId, title, signal }: GenerationContext) {
  // Track the latest chunk progress so a failure can localize WHICH chunk broke (Phase 3 error
  // localization). Without this, the failed job would lose completedChunks/totalChunks and the
  // client couldn't show the failing segment in the visual cells.
  let lastProgress: { completedChunks: number; totalChunks: number; progressMessage?: string } | undefined;

  try {
    const provider = getProvider(effectiveInput.provider);
    const audio = await provider.generate({
      ...effectiveInput,
      jobId: baseJob.id,
      scriptId,
      title,
      signal,
      onProgress: async (progress) => {
        lastProgress = { completedChunks: progress.completedChunks, totalChunks: progress.totalChunks, progressMessage: progress.message };
        // The user can cancel or delete mid-run; either way this job record must stay gone.
        if (signal.aborted || !(await jobExists(baseJob.id))) return;
        await saveJob({
          ...baseJob,
          status: "generating",
          ...progress,
          progressMessage: progress.message,
          content: progress.message
        });
      }
    });

    // Mastering and the merge run after the last chunk, where no request is in flight for a cancel
    // to abort. A Stop pressed then must still win, and a job deleted then must stay deleted - the
    // success save used to recreate the record and leave its audio orphaned on disk.
    if (signal.aborted || !(await jobExists(baseJob.id))) {
      await discardGeneratedOutput(audio);
      if (signal.aborted && (await jobExists(baseJob.id))) {
        await saveJob({
          ...baseJob,
          status: "cancelled",
          completedChunks: lastProgress?.completedChunks,
          totalChunks: lastProgress?.totalChunks,
          progressMessage: lastProgress?.progressMessage,
          error: "Cancelled.",
          content: "Generation was cancelled; the finished audio was discarded."
        });
      }
      return;
    }
    await saveJob({
      ...baseJob,
      format: audio.format,
      status: "completed",
      completedChunks: lastProgress?.totalChunks,
      totalChunks: lastProgress?.totalChunks,
      progressMessage: "Audio generation completed.",
      audioFile: audio.filename,
      rawAudioFile: audio.rawAudioFile,
      audiobookManifestFile: audio.audiobookManifestFile,
      audiobookChapters: audio.audiobookChapters,
      referenceTranscriptUsed: audio.metadata?.referenceTranscriptUsed === true,
      content: formatJobContent(provider.name, audio)
    });
  } catch (error) {
    // A deleted job stays deleted — never recreate the record we are about to write into.
    if (!(await jobExists(baseJob.id))) return;
    const cancelled = isCancellation(error);
    await saveJob({
      ...baseJob,
      status: cancelled ? "cancelled" : "failed",
      completedChunks: lastProgress?.completedChunks,
      totalChunks: lastProgress?.totalChunks,
      progressMessage: lastProgress?.progressMessage,
      error: cancelled ? "Cancelled." : providerErrorMessage(error),
      content: cancelled
        ? "Generation was cancelled before audio output was created."
        : "Generation failed before audio output was created."
    }).catch(() => undefined);
  } finally {
    releaseGeneration(baseJob.id);
  }
}

export async function startVoiceGeneration(input: GenerateVoiceRequest): Promise<GenerationStarted> {
  let effectiveInput = { ...input };
  if (input.voiceProfileId) {
    // A deleted or mistyped profile id is the caller's to fix. Left to itself, readFile's ENOENT
    // reached the client as HTTP 500 with this machine's absolute data path in the message.
    const saved = await getVoiceProfile(input.voiceProfileId).catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        throw new GenerationRequestError("This saved voice profile no longer exists. Choose another profile or upload a reference clip.");
      }
      throw error;
    });
    effectiveInput = {
      ...effectiveInput,
      referenceAudio: effectiveInput.referenceAudio || saved.referenceAudio,
      referenceText: effectiveInput.referenceText || saved.profile.referenceText,
      referenceQualityReport: effectiveInput.referenceQualityReport || saved.profile.qualityReport
    };
  }
  // Voice Design is creative and can change age/gender/timbre between independent calls. The
  // first completed line for an NPC is persisted as its canonical local anchor; every later line
  // uses isolated reference cloning so the character remains the same actor across sessions.
  if (
    effectiveInput.productionMode === "game_npc" &&
    effectiveInput.npcCharacterId &&
    !effectiveInput.referenceAudio &&
    !effectiveInput.voiceProfileId
  ) {
    const anchor = await getNpcVoiceAnchor(effectiveInput.npcCharacterId);
    if (anchor) {
      effectiveInput = {
        ...effectiveInput,
        referenceAudio: anchor.referenceAudio,
        // NPC uses reference-only cloning plus official style control. Hi-Fi prompt continuation
        // ignores style instructions, so the anchor transcript is stored for provenance but not
        // sent as prompt_text for dialogue acting.
        referenceText: "",
        cloneMode: "high_fidelity",
        cloneStrength: 2,
        denoiseReference: false,
      };
    }
  }
  // Burmese scripts get the production QA layer (pronunciation normalization + approval gate +
  // reference-quality block) automatically — keyed on the detected language, not a provider.
  const isBurmeseScript = detectScriptLanguage(effectiveInput.script).code === "my";

  if (isBurmeseScript && effectiveInput.referenceQualityReport?.status === "block") {
    throw new GenerationRequestError("Reference audio quality is blocked. Upload a cleaner voice sample.");
  }

  let normalizationChanges = 0;
  if (isBurmeseScript) {
    // Approval is needed only when normalization changed something, and then it must cover the
    // exact text that will be spoken: if the rules or the script changed since the preview, the
    // normalized script differs and must be approved again.
    const normalized = normalizeBurmeseScript(effectiveInput.script);
    if (!burmeseApprovalSatisfied(normalized, effectiveInput)) {
      // Say which case it is: never approved, or approved text that no longer matches.
      throw new GenerationRequestError(
        effectiveInput.normalizationApproved
          ? "The Burmese pronunciation changed since it was approved. Review and approve it again."
          : "Review and approve the Burmese pronunciation before generating."
      );
    }
    normalizationChanges = normalized.changes.length;
    // The gate above is the authority; tell the preflight it has been satisfied.
    effectiveInput = { ...effectiveInput, script: normalized.normalizedScript, normalizationApproved: true };
  }

  const preflight = preflightProvider(effectiveInput);
  if (!preflight.ok) {
    throw new ProviderPreflightError(preflight);
  }

  const scriptRecord = await saveScript({ title: effectiveInput.title, script: effectiveInput.script });
  const jobId = createJobId();
  const createdAt = localIsoString();
  const baseJob = {
    id: jobId,
    scriptId: scriptRecord.id,
    title: scriptRecord.title,
    provider: effectiveInput.provider,
    format: effectiveInput.format,
    speed: effectiveInput.speed,
    emotion: effectiveInput.emotion,
    voiceProfileId: effectiveInput.voiceProfileId,
    normalizationChanges,
    referenceQualityScore: effectiveInput.referenceQualityReport?.score,
    productionMode: effectiveInput.productionMode || "voice_over",
    npcCharacterId: effectiveInput.npcCharacterId,
    npcLineId: effectiveInput.npcLineId,
    // The provider updates this on completion after it knows whether the selected backend supports
    // target-only transcript conditioning. Generating/failed jobs keep the conservative false value.
    referenceTranscriptUsed: false,
    createdAt
  };

  const controller = registerGeneration(jobId);
  await saveJob({
    ...baseJob,
    status: "generating",
    completedChunks: 0,
    totalChunks: 0,
    progressMessage: "Preparing audio generation.",
    content: "Generation is in progress."
  });

  // Fire-and-forget: the job record is the source of truth from here. The client polls it for
  // live progress and the final result, so a long multi-chunk generation no longer depends on a
  // single long-lived HTTP request staying open.
  void runGeneration({
    baseJob,
    effectiveInput,
    scriptId: scriptRecord.id,
    title: scriptRecord.title,
    signal: controller.signal
  }).catch(() => undefined);

  return {
    jobId,
    scriptId: scriptRecord.id,
    status: "generating",
    provider: effectiveInput.provider,
    format: effectiveInput.format,
    createdAt
  };
}

export class ResumeError extends Error {}

/** A stopped or failed job with a checkpoint on disk can continue instead of starting over. */
export async function resumableFrom(job: Pick<JobRecord, "id" | "status">) {
  if (job.status !== "failed" && job.status !== "cancelled") return undefined;
  const manifest = await readSegmentManifest(stemForJob(job.id));
  if (!manifest || manifest.status !== "in_progress" || !manifest.script || !manifest.plan?.length) return undefined;
  return { completedChunks: manifest.segments.length, totalChunks: manifest.plan.length };
}

/**
 * Continues a failed/stopped job from its checkpoint: the finished takes are reused as-is and only
 * the remaining chunks are rendered. Everything is rebuilt from the checkpoint - the normalized,
 * already-approved script, the reference clip and every voice setting - so the continuation is the
 * same generation, not a new one with today's settings.
 */
export async function resumeVoiceGeneration(jobId: string) {
  const job = await getJob(jobId);
  if (!job) throw new ResumeError("History item not found.");
  const resumable = await resumableFrom(job);
  if (!resumable) throw new ResumeError("This job has no checkpoint to resume. Generate it again.");
  if (isGenerationRunning(jobId)) throw new ResumeError("This job is already running.");

  const manifest = (await readSegmentManifest(stemForJob(jobId)))!;
  const referenceAudio = await readCheckpointReference(manifest);
  const effectiveInput: GenerateVoiceRequest & { resume: true } = {
    title: job.title,
    script: manifest.script!,
    provider: "voxcpm2",
    format: "wav",
    speed: job.speed,
    emotion: job.emotion,
    cloneMode: manifest.voice.cloneMode as GenerateVoiceRequest["cloneMode"],
    cloneStrength: manifest.voice.cloneStrength,
    inferenceTimesteps: manifest.voice.inferenceTimesteps,
    normalizeText: manifest.voice.normalizeText,
    denoiseReference: manifest.voice.denoiseReference,
    referenceAudio,
    voiceDescription: manifest.voice.voiceDescription,
    productionMode: (manifest.productionMode || job.productionMode || "voice_over") as GenerateVoiceRequest["productionMode"],
    narrateChapterTitles: manifest.voice.narrateChapterTitles,
    npcCharacterId: job.npcCharacterId,
    npcLineId: job.npcLineId,
    voiceProfileId: job.voiceProfileId,
    resume: true
  };

  const { review: _review, status: _status, content: _content, error: _error, ...record } = job;
  const baseJob: BaseJob = { ...record, createdAt: job.createdAt };
  const controller = registerGeneration(jobId);
  await saveJob({
    ...baseJob,
    status: "generating",
    completedChunks: resumable.completedChunks,
    totalChunks: resumable.totalChunks,
    progressMessage: `Resuming at audio segment ${resumable.completedChunks + 1} of ${resumable.totalChunks}.`,
    content: "Generation is in progress."
  });
  void runGeneration({
    baseJob,
    effectiveInput,
    scriptId: job.scriptId,
    title: job.title,
    signal: controller.signal
  }).catch(() => undefined);

  return { jobId, status: "generating" as const, ...resumable };
}
