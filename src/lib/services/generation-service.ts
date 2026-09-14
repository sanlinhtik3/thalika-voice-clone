import { localIsoString } from "@/lib/file-utils";
import { detectScriptLanguage } from "@/lib/language-utils";
import { normalizeBurmeseScript } from "@/lib/burmese-normalizer";
import { toUnicodeBurmese } from "@/lib/zawgyi";
import { preflightProvider } from "@/lib/provider-capabilities";
import { getProvider } from "@/lib/providers";
import { RemoteProviderError } from "@/lib/providers/hf-utils";
import { createJobId, jobExists, saveJob } from "@/lib/storage/job-store";
import { readBurmeseLexicon } from "@/lib/storage/burmese-lexicon-store";
import { saveScript } from "@/lib/storage/script-store";
import { getNpcVoiceAnchor } from "@/lib/storage/npc-character-store";
import { getVoiceProfile } from "@/lib/storage/voice-profile-store";
import { isCancellation, registerGeneration, releaseGeneration } from "./generation-control";
import type { GenerateVoiceRequest, GenerateVoiceResult, JobRecord, ProviderPreflightResult } from "@/lib/types";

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
  // The voice description reaches the model verbatim as Voice Design / Style Control text, so a
  // Zawgyi-typed description needs the same conversion the script gets in the Burmese normalizer.
  if (effectiveInput.voiceDescription) {
    effectiveInput.voiceDescription = toUnicodeBurmese(effectiveInput.voiceDescription).text;
  }
  if (input.voiceProfileId) {
    const saved = await getVoiceProfile(input.voiceProfileId);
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
    throw new RemoteProviderError("Blocked reference audio", {
      publicMessage: "Reference audio quality is blocked. Upload a cleaner voice sample."
    });
  }

  let normalizationChanges = 0;
  if (isBurmeseScript) {
    const lexicon = await readBurmeseLexicon();
    const normalized = normalizeBurmeseScript(effectiveInput.script, lexicon.entries, lexicon.revision);
    if (
      !effectiveInput.normalizationApproved ||
      effectiveInput.lexiconRevision !== lexicon.revision ||
      effectiveInput.approvedNormalizedScript !== normalized.normalizedScript
    ) {
      throw new RemoteProviderError("Burmese normalization approval required", {
        publicMessage: "Burmese pronunciation preview changed. Review and approve it before generation."
      });
    }
    normalizationChanges = normalized.changes.length;
    effectiveInput = { ...effectiveInput, script: normalized.normalizedScript };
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
    lexiconRevision: effectiveInput.lexiconRevision,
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
  const controller = registerGeneration(jobId);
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
