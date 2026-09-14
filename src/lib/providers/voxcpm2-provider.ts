import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  buildAudiobookChapterMarkers,
  buildAudiobookManifest,
  buildAudiobookPlan,
  splitAudiobookForSpeech,
  type AudiobookPlan,
  type AudiobookSpeechChunk,
} from "../audiobook";
import {
  convertRemoteAudioToPcm24Wav,
  measurePcm24Chunk,
  mergeWavFiles,
  type PcmWavConversionResult
} from "../audio-utils";
import { masterSpeechChunks, targetPausesFor } from "../audio-mastering";
import {
  pruneSegmentDirs,
  readSegmentManifest,
  segmentDirPath,
  stemForJob,
  writeSegmentManifest,
  type SegmentManifest,
  type StoredSegment,
} from "../storage/segment-store";
import { ensureDataDirs, outputsDir, safeJoin, sanitizeFilename } from "../file-utils";
import { REMOTE_TTS_CHUNK_POLICY } from "../script-limits";
import {
  countSpeechGraphemes,
  splitScriptForAdaptiveSpeech,
  type SpeechChunk,
} from "../script-chunker";
import type {
  AudiobookChapterMarker,
  GenerateVoiceInput,
  GenerateVoiceResult,
  ReferenceAudioPayload,
} from "../types";
import { appendGenerationLog } from "../storage/generation-log";
import {
  buildVoiceTakeStats,
  audibleConsistencyFlags,
  consistencyOutlierReasons,
  isVoiceConsistencyOutlier,
  voiceConsistencyScore,
  type VoiceTakeStats,
} from "../voice-consistency";
import type { TTSProvider } from "./base";
import {
  assertOkResponse,
  extractAudioUrlFromEvents,
  fetchTextWithTimeout,
  fetchWithTimeout,
  getHFInferenceTimeout,
  getHFRequestTimeout,
  parseSSEData,
  parseUploadResponse,
  readJsonResponse,
  RemoteProviderError,
  shouldRetryHFError,
  summarizeRemoteEvents,
  TimeoutError,
  withRetry
} from "./hf-utils";
import { getVoxCPM2BaseUrl, isLocalVoxCPM2Endpoint } from "./voxcpm2-health";
import { modelTextNormalizerApplies } from "../language-utils";

export { modelTextNormalizerApplies };
import { GenerationCancelledError, isCancellation } from "../services/generation-control";

// Extra /generate args appended AFTER the 8 public-Space args. These controls are exposed by the
// local server (and any self-hosted Space) but NOT by the public demo — so they must only be sent
// when the endpoint actually accepts them, or the public Space's fixed 8-arg signature 500s.
//
// Local server contract (local-server/server.py): args 9-11 are inference_timesteps,
// retry_badcase, and the deterministic consistency seed. NPC Style Control uses the ordinary
// control field and is therefore compatible with the public eight-argument payload.
// The user's "Quality steps" slider drives inference_timesteps; retry_badcase is on for stability.
// For a NON-local self-hosted Space, VOXCPM2_EXTRA_PARAMS is the expert escape hatch instead.
function resolveExtraGenerateParams(
  isLocal: boolean,
  inferenceTimesteps: number | undefined,
  consistencySeed: number,
) {
  if (isLocal) {
    return [Math.min(30, Math.max(4, inferenceTimesteps ?? 24)), true, consistencySeed];
  }
  const raw = process.env.VOXCPM2_EXTRA_PARAMS?.trim();
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * The seed is derived from the VOICE alone - the reference clip, the NPC identity key or the design
 * description - never from the tuning controls.
 *
 * It used to hash Clone mode, Clone strength, Text normalization and Reference denoise in as well,
 * so nudging Clone strength from 2.0 to 2.2 also swapped the random starting noise: what the user
 * heard was a new take AND a new setting at once, and there was no way to tell which setting helped.
 * With the seed fixed per voice, re-rendering after a slider change starts from the same noise, so
 * the difference heard comes from the setting.
 */
export function stableVoiceSeed(input: GenerateVoiceInput) {
  const identity = input.referenceAudio?.dataUrl || input.voiceIdentityKey?.trim() || input.voiceDescription?.trim() || "thalika-voice";
  const digest = createHash("sha256").update(identity).digest();
  return digest.readUInt32BE(0) & 0x7fffffff;
}

function alternateTakeSeed(seed: number, takeIndex: number) {
  return (seed + takeIndex * 104_729) & 0x7fffffff;
}

// QA flag: keep an un-mastered raw sibling output for A/B comparison in History.
function keepRawOutput() {
  const value = process.env.THALIKA_KEEP_RAW_OUTPUT?.trim().toLowerCase();
  return value === "1" || value === "true" || value === "yes";
}

function useRemoteWarmup() {
  const value = process.env.VOXCPM_REMOTE_WARMUP?.trim().toLowerCase();
  return value === "1" || value === "true" || value === "yes";
}

function decodeReferenceAudio(referenceAudio: ReferenceAudioPayload) {
  const match = referenceAudio.dataUrl.match(/^data:(audio\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!match) {
    throw new RemoteProviderError("Invalid reference audio", {
      publicMessage: "VoxCPM2 requires a valid audio reference file."
    });
  }

  return {
    mimeType: match[1],
    bytes: Buffer.from(match[2], "base64")
  };
}

type DecodedReferenceAudio = ReturnType<typeof decodeReferenceAudio>;

const REFERENCE_STATS_CACHE_LIMIT = 8;
const referenceStatsCache = new Map<string, VoiceTakeStats>();

function referenceStatsCacheKey(decoded: DecodedReferenceAudio, referenceText: string) {
  return createHash("sha256")
    .update(decoded.bytes)
    .update("\0")
    .update(referenceText)
    .digest("hex");
}

function readCachedReferenceStats(key: string) {
  const cached = referenceStatsCache.get(key);
  if (!cached) return undefined;
  referenceStatsCache.delete(key);
  referenceStatsCache.set(key, cached);
  return cached;
}

function cacheReferenceStats(key: string, stats: VoiceTakeStats) {
  referenceStatsCache.delete(key);
  referenceStatsCache.set(key, stats);
  while (referenceStatsCache.size > REFERENCE_STATS_CACHE_LIMIT) {
    const oldestKey = referenceStatsCache.keys().next().value;
    if (!oldestKey) break;
    referenceStatsCache.delete(oldestKey);
  }
}

async function analyzeReferenceTake(
  decoded: DecodedReferenceAudio,
  referenceText: string,
) {
  const cacheKey = referenceStatsCacheKey(decoded, referenceText);
  const cached = readCachedReferenceStats(cacheKey);
  if (cached) return { stats: cached, cached: true };

  const referenceWav = await convertRemoteAudioToPcm24Wav(decoded.bytes);
  const stats = buildVoiceTakeStats(referenceText, measurePcm24Chunk(referenceWav.wav));
  cacheReferenceStats(cacheKey, stats);
  return { stats, cached: false };
}

async function uploadReferenceAudio(
  baseUrl: string,
  referenceAudio: ReferenceAudioPayload,
  decoded: DecodedReferenceAudio,
  signal?: AbortSignal,
) {
  const { bytes, mimeType } = decoded;
  const filename = sanitizeFilename(referenceAudio.filename || "reference.wav");
  const form = new FormData();
  form.append("files", new Blob([bytes], { type: mimeType }), filename);

  const response = await fetchWithTimeout(`${baseUrl}/gradio_api/upload`, {
    method: "POST",
    body: form,
    signal
  });
  assertOkResponse(response, "VoxCPM2 reference audio upload failed");

  const json = await readJsonResponse<unknown>(response, "Invalid response from VoxCPM2 Space.");
  return parseUploadResponse(json);
}

// A submission (POST) enqueues remote inference and returns an event id; the result (GET)
// only reads that queued job's output. Retrying the POST starts a *new* inference, so the
// two stages need different retry policies — see shouldRetrySubmit and the staged retries below.
export function buildVoxCPM2GenerateData(
  input: GenerateVoiceInput,
  uploadedReferencePath: string | undefined,
  scriptChunk: string,
  isLocal: boolean,
  consistencySeed: number,
) {
  const cloneMode = input.cloneMode || "high_fidelity";
  // cfg_value (a.k.a. cloneStrength): higher = stronger adherence to the reference = more consistent
  // timbre across chunks (at some naturalness cost). For high_fidelity we prioritize cross-chunk
  // stability over naturalness (per the explicit stability-first goal), so default higher. `balanced`
  // keeps the lower, more natural value. The user's slider still overrides both.
  const cloneStrength = Math.min(3, Math.max(1, input.cloneStrength ?? (cloneMode === "high_fidelity" ? 2.5 : 1.7)));
  const denoiseReference = input.denoiseReference ?? false;
  // The user's toggle only means "use the model's normalizer where it is correct".
  const normalizeText = (input.normalizeText ?? true) && modelTextNormalizerApplies(scriptChunk);
  // NEVER send prompt_wav_path/prompt_text. VoxCPM's prompt-continuation mode speaks the prompt
  // transcript BEFORE the target text, which surfaces as the reference clip leaking into the
  // output. Measured against the local server (28-character target, 21.8s reference):
  //     reference_wav_path only .................. 2.24s  (correct)
  //     + prompt_wav_path/prompt_text ............ 8.96s  (continuous speech, no gap)
  // reference_wav_path alone is VoxCPM2's structurally-isolated cloning path and is the only mode
  // that returns target-only audio, so cloning always uses it. args 4/5 stay false/"" forever.
  const usePromptText = false;
  // Standard cloning stays target-only. Game NPC rendering intentionally uses VoxCPM2's official
  // reference + parenthesized Style Control mode: the anchor supplies identity while this concise
  // instruction supplies per-line acting.
  const isVoiceDesign = !uploadedReferencePath && Boolean(input.voiceDescription?.trim());
  const isNpcStyleControl = Boolean(
    uploadedReferencePath &&
    input.productionMode === "game_npc" &&
    input.voiceDescription?.trim()
  );
  const controlInstruction = isVoiceDesign || isNpcStyleControl ? input.voiceDescription!.trim() : "";
  // Resolve per-endpoint: local server gets [inference_timesteps, retry_badcase]; a self-hosted
  // Space gets VOXCPM2_EXTRA_PARAMS; the public demo gets nothing (its 8-arg signature would 500).
  const extraParams = resolveExtraGenerateParams(isLocal, input.inferenceTimesteps, consistencySeed);
  const data: unknown[] = [
    scriptChunk,
    controlInstruction,
    // null audio = Voice Design (no reference); else the uploaded reference FileData for cloning.
    uploadedReferencePath
      ? {
          path: uploadedReferencePath,
          orig_name: sanitizeFilename(input.referenceAudio?.filename || "reference.wav"),
          mime_type: input.referenceAudio?.mimeType || "audio/wav",
          meta: { _type: "gradio.FileData" }
        }
      : null,
    usePromptText,
    "",
    cloneStrength,
    normalizeText,
    denoiseReference,
    // Local server (or a self-hosted Space via VOXCPM2_EXTRA_PARAMS) gets extra controls the
    // public demo rejects: [inference_timesteps, retry_badcase]. Resolved per-endpoint so the
    // public Space's fixed 8-arg signature never receives local-only controls.
    ...extraParams
  ];
  return data;
}

async function submitVoxCPM2Generation(
  baseUrl: string,
  input: GenerateVoiceInput,
  uploadedReferencePath: string | undefined,
  scriptChunk: string,
  isLocal: boolean,
  consistencySeed: number,
) {
  const data = buildVoxCPM2GenerateData(
    input,
    uploadedReferencePath,
    scriptChunk,
    isLocal,
    consistencySeed,
  );
  const body = {
    data
  };

  const response = await fetchWithTimeout(`${baseUrl}/gradio_api/call/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: input.signal
  });
  assertOkResponse(response, "VoxCPM2 remote inference failed");

  const json = await readJsonResponse<{ event_id?: string }>(response, "Invalid response from VoxCPM2 Space.");
  if (!json.event_id) {
    throw new RemoteProviderError("Missing Gradio event id", {
      publicMessage: "Invalid response from VoxCPM2 Space."
    });
  }

  return { eventId: json.event_id };
}

async function fetchVoxCPM2Result(
  baseUrl: string,
  eventId: string,
  input: GenerateVoiceInput,
  chunkIndex: number,
  chunkCount: number
) {
  const { response: resultResponse, text: resultText } = await fetchTextWithTimeout(`${baseUrl}/gradio_api/call/generate/${eventId}`, {
    method: "GET",
    headers: { Accept: "text/event-stream" },
    signal: input.signal
  });
  assertOkResponse(resultResponse, "VoxCPM2 remote inference failed");

  const events = parseSSEData(resultText);
  try {
    return extractAudioUrlFromEvents(events, baseUrl);
  } catch (error) {
    await appendGenerationLog("remote_sse_without_audio", {
      jobId: input.jobId,
      chunk: chunkIndex + 1,
      chunks: chunkCount,
      events: JSON.stringify(summarizeRemoteEvents(events)),
      error: diagnosticError(error)
    });
    throw error;
  }
}

// A submission timeout is ambiguous: the job may already be queued, so re-POSTing would run
// inference twice. Only retry the submit on an explicit pre-enqueue rejection (429/503).
function shouldRetrySubmit(error: unknown) {
  return error instanceof RemoteProviderError && error.retryable;
}

// The public Space rejects bursts of submissions with 503 under load; retry patiently (with
// capped backoff) so a transient busy window doesn't surface as a hard generation failure.
// Safe because a rejected submission never enqueued inference — no duplicate-run risk.
const SUBMIT_RETRY_ATTEMPTS = 5;

// Client-side retry_badcase: VoxCPM occasionally emits a repeated phrase, reference echo, or a
// cross-chunk acoustic drift. Evaluate the target take against one immutable reference/first-take
// anchor plus the rolling accepted baseline before spending an alternate-seed retry.
const BADCASE_MAX_RETRIES = 2;

async function downloadRemoteAudio(audioUrl: string, signal?: AbortSignal) {
  const response = await fetchWithTimeout(audioUrl, { method: "GET", signal });
  assertOkResponse(response, "VoxCPM2 audio download failed");

  const contentType = response.headers.get("content-type") || "";
  if (contentType && !contentType.includes("audio") && !contentType.includes("octet-stream")) {
    throw new RemoteProviderError("Unexpected VoxCPM2 audio response type", {
      publicMessage: "Invalid response from VoxCPM2 Space."
    });
  }

  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length === 0) {
    throw new RemoteProviderError("Empty VoxCPM2 audio response", {
      publicMessage: "VoxCPM2 audio download failed."
    });
  }

  return bytes;
}

function normalizeVoxCPM2Error(error: unknown) {
  if (error instanceof TimeoutError) return "Remote inference timed out.";
  if (error instanceof RemoteProviderError) return error.publicMessage;
  return "VoxCPM2 remote inference failed";
}

function diagnosticError(error: unknown) {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return "Unknown remote inference error";
}

type PlannedSpeechChunk = SpeechChunk | AudiobookSpeechChunk;

function rawFileFor(index: number) {
  return `raw-${String(index).padStart(3, "0")}.wav`;
}

function storedSegmentFor(
  index: number,
  chunk: PlannedSpeechChunk,
  seed: number,
  durationSeconds: number,
  flags: string[],
): StoredSegment {
  return {
    index,
    text: chunk.text,
    pauseAfterMs: chunk.pauseAfterMs,
    seed,
    rawFile: rawFileFor(index),
    durationSeconds,
    ...(flags.length ? { flags } : {}),
    paragraphIndex: chunk.paragraphIndex,
    ...(isAudiobookSpeechChunk(chunk)
      ? {
          chapterIndex: chunk.chapterIndex,
          chapterTitle: chunk.chapterTitle,
          chapterChunkIndex: chunk.chapterChunkIndex,
          chapterChunkCount: chunk.chapterChunkCount,
        }
      : {}),
  };
}

/**
 * Opens this job's checkpoint: a sidecar directory holding the reference clip, the full chunk plan
 * and - appended as each one is accepted - the UNPROCESSED take of every chunk. Written BEFORE the
 * first chunk renders, so a crash at chunk 20 of 24 leaves 19 recoverable takes behind instead of a
 * temp directory that the OS eventually deletes.
 *
 * On resume it reopens the existing checkpoint instead, after proving the plan is identical (a
 * changed script or chunk policy would splice audio from two different generations).
 */
async function openCheckpoint(
  input: GenerateVoiceInput,
  stem: string,
  speechChunks: PlannedSpeechChunk[],
  consistencySeed: number,
  productionMode: string,
  narrateChapterTitles: boolean | undefined,
): Promise<{ manifest: SegmentManifest; resumedSegments: number }> {
  const plan = speechChunks.map((chunk) => ({ text: chunk.text, pauseAfterMs: chunk.pauseAfterMs }));
  if (input.resume) {
    const existing = await readSegmentManifest(stem);
    if (!existing || existing.status === "complete") {
      throw new RemoteProviderError("No checkpoint to resume", {
        publicMessage: "There is nothing to resume for this job. Generate it again.",
      });
    }
    if (JSON.stringify(existing.plan) !== JSON.stringify(plan)) {
      throw new RemoteProviderError("Checkpoint plan mismatch", {
        publicMessage: "This job's segment plan changed since it stopped, so it cannot be resumed. Generate it again.",
      });
    }
    // Only a contiguous prefix of takes is trusted; anything after a gap is re-rendered.
    const segments: StoredSegment[] = [];
    for (const [index, segment] of [...existing.segments].sort((a, b) => a.index - b.index).entries()) {
      if (segment.index !== index) break;
      try {
        await fs.access(path.join(segmentDirPath(stem), segment.rawFile));
      } catch {
        break;
      }
      segments.push(segment);
    }
    existing.segments = segments;
    return { manifest: existing, resumedSegments: segments.length };
  }

  const directory = segmentDirPath(stem);
  await fs.rm(directory, { recursive: true, force: true });
  await fs.mkdir(directory, { recursive: true });

  let referenceFile: string | undefined;
  if (input.referenceAudio) {
    const extension = path.extname(sanitizeFilename(input.referenceAudio.filename || "reference.wav")) || ".wav";
    referenceFile = `reference${extension}`;
    await fs.writeFile(path.join(directory, referenceFile), decodeReferenceAudio(input.referenceAudio).bytes);
  }

  const manifest: SegmentManifest = {
    version: 1,
    status: "in_progress",
    stem,
    jobId: input.jobId,
    masterFile: `${stem}.wav`,
    title: input.title,
    createdAt: new Date().toISOString(),
    plan,
    script: input.script,
    productionMode,
    consistencySeed,
    voice: {
      referenceFile,
      referenceFilename: input.referenceAudio?.filename,
      referenceMimeType: input.referenceAudio?.mimeType,
      voiceDescription: input.voiceDescription,
      productionMode,
      cloneMode: input.cloneMode || "high_fidelity",
      cloneStrength: input.cloneStrength,
      inferenceTimesteps: input.inferenceTimesteps,
      normalizeText: input.normalizeText,
      denoiseReference: input.denoiseReference,
      narrateChapterTitles,
    },
    segments: [],
  };
  await writeSegmentManifest(manifest);
  return { manifest, resumedSegments: 0 };
}

/**
 * Renders ONE chunk of speech and returns it as a PCM24 master buffer.
 *
 * Segment regeneration uses this instead of re-entering generateRemote, so a redo goes through the
 * same payload builder, the same upload, and the same retry policy as the original take.
 */
export async function renderSegmentAudio(options: {
  jobId: string;
  text: string;
  seed: number;
  referenceAudio?: ReferenceAudioPayload;
  voiceDescription?: string;
  productionMode?: GenerateVoiceInput["productionMode"];
  cloneMode?: GenerateVoiceInput["cloneMode"];
  cloneStrength?: number;
  inferenceTimesteps?: number;
  normalizeText?: boolean;
  denoiseReference?: boolean;
  signal?: AbortSignal;
}) {
  const baseUrl = await getVoxCPM2BaseUrl();
  const isLocal = await isLocalVoxCPM2Endpoint();
  const input = {
    jobId: options.jobId,
    scriptId: "",
    script: options.text,
    provider: "voxcpm2",
    format: "wav",
    speed: 1,
    emotion: "neutral",
    referenceAudio: options.referenceAudio,
    referenceText: "",
    voiceDescription: options.voiceDescription,
    productionMode: options.productionMode,
    cloneMode: options.cloneMode,
    cloneStrength: options.cloneStrength,
    inferenceTimesteps: options.inferenceTimesteps,
    normalizeText: options.normalizeText,
    denoiseReference: options.denoiseReference,
    signal: options.signal,
  } as GenerateVoiceInput;

  let uploadedReferencePath: string | undefined;
  if (options.referenceAudio) {
    const decoded = decodeReferenceAudio(options.referenceAudio);
    uploadedReferencePath = await withRetry(
      () => uploadReferenceAudio(baseUrl, options.referenceAudio!, decoded, options.signal),
      shouldRetryHFError,
      2,
    );
  }

  const submission = await withRetry(
    () => submitVoxCPM2Generation(baseUrl, input, uploadedReferencePath, options.text, isLocal, options.seed),
    shouldRetrySubmit,
    SUBMIT_RETRY_ATTEMPTS,
  );
  const remoteAudioUrl = await withRetry(
    () => fetchVoxCPM2Result(baseUrl, submission.eventId, input, 0, 1),
    shouldRetryHFError,
    2,
  );
  const audio = await withRetry(() => downloadRemoteAudio(remoteAudioUrl, options.signal), shouldRetryHFError, 2);
  return convertRemoteAudioToPcm24Wav(audio);
}

function isAudiobookSpeechChunk(chunk: PlannedSpeechChunk): chunk is AudiobookSpeechChunk {
  return "chapterIndex" in chunk;
}

async function generateRemote(input: GenerateVoiceInput) {
  // Voice Design = no reference + a description; the model creates a new voice from the text.
  const referenceAudio = input.referenceAudio;
  const isVoiceDesign = !referenceAudio && Boolean(input.voiceDescription?.trim());
  if (!referenceAudio && !isVoiceDesign) {
    throw new RemoteProviderError("Missing reference audio", {
      publicMessage: "VoxCPM2 requires reference audio for voice cloning."
    });
  }

  await ensureDataDirs();
  const baseUrl = await getVoxCPM2BaseUrl();
  const isLocal = await isLocalVoxCPM2Endpoint();
  let consistencySeed = stableVoiceSeed(input);
  const productionMode = input.productionMode || "voice_over";
  const audiobookPlan: AudiobookPlan | undefined =
    productionMode === "audiobook"
      ? buildAudiobookPlan(input.script, {
          fallbackTitle: input.title,
          narrateChapterTitles: input.narrateChapterTitles ?? true,
        })
      : undefined;
  const speechChunks: PlannedSpeechChunk[] = audiobookPlan
    ? splitAudiobookForSpeech(audiobookPlan, REMOTE_TTS_CHUNK_POLICY)
    : splitScriptForAdaptiveSpeech(input.script, REMOTE_TTS_CHUNK_POLICY);
  const chunks = speechChunks.map((chunk) => chunk.text);
  if (chunks.length === 0) {
    throw new RemoteProviderError("Empty script", {
      publicMessage: "Script is required."
    });
  }

  let uploadedReferencePath: string | undefined;
  let referenceTakeStats: VoiceTakeStats | undefined;
  if (referenceAudio) {
    const decodedReference = decodeReferenceAudio(referenceAudio);
    uploadedReferencePath = await withRetry(
      () => uploadReferenceAudio(baseUrl, referenceAudio, decodedReference, input.signal),
      shouldRetryHFError,
      2,
      async (error, attempt) => {
        await appendGenerationLog("reference_upload_retry", {
          jobId: input.jobId,
          attempt,
          error: diagnosticError(error)
        });
      }
    );
    try {
      const analyzed = await analyzeReferenceTake(
        decodedReference,
        input.referenceText?.trim() || "",
      );
      referenceTakeStats = analyzed.stats;
      await appendGenerationLog("reference_acoustic_analysis_completed", {
        jobId: input.jobId,
        cached: analyzed.cached,
      });
    } catch (error) {
      await appendGenerationLog("reference_acoustic_analysis_skipped", {
        jobId: input.jobId,
        error: diagnosticError(error),
      });
    }
  }
  // Named after the job, so a failed or stopped job can always find its own checkpoint.
  const outputStem = sanitizeFilename(stemForJob(input.jobId));
  const segmentDir = segmentDirPath(outputStem);
  const temporaryDir = await fs.mkdtemp(path.join(os.tmpdir(), "thalika-voxcpm2-"));
  let result: GenerateVoiceResult | undefined;

  try {
    const audioChunkPaths: string[] = [];
    const remoteFormats = new Set<string>();
    const acceptedTakeStats: VoiceTakeStats[] = [];
    const { manifest: checkpoint, resumedSegments } = await openCheckpoint(
      input,
      outputStem,
      speechChunks,
      consistencySeed,
      productionMode,
      audiobookPlan?.narrateChapterTitles,
    );
    // A resumed job keeps the seed it started with, whatever the seed rule is today, so the chunks
    // rendered after the resume come from the same generation as the ones before it.
    if (input.resume && checkpoint.consistencySeed !== undefined) consistencySeed = checkpoint.consistencySeed;
    // Rebuild the running state from the takes already on disk: their paths feed the merge, and
    // their measured stats seed the consistency check exactly as if they had just been accepted.
    for (const segment of checkpoint.segments) {
      const takePath = path.join(segmentDir, segment.rawFile);
      audioChunkPaths.push(takePath);
      acceptedTakeStats.push(buildVoiceTakeStats(segment.text, measurePcm24Chunk(await fs.readFile(takePath))));
      remoteFormats.add("wav");
    }
    if (resumedSegments > 0) {
      await appendGenerationLog("generation_resumed", { jobId: input.jobId, fromChunk: resumedSegments + 1, chunks: chunks.length });
    }
    await appendGenerationLog("generation_started", {
      jobId: input.jobId,
      provider: "voxcpm2",
      backend: isLocal ? "local" : "huggingface-space",
      consistencySeed: isLocal ? consistencySeed : "unsupported",
      characters: input.script.length,
      chunks: chunks.length,
      chunkPolicy: "adaptive-semantic-duration",
      chunkTargetSeconds: REMOTE_TTS_CHUNK_POLICY.targetSeconds,
      chunkHardMaximumSeconds: REMOTE_TTS_CHUNK_POLICY.hardMaximumSeconds,
      productionMode,
      audiobookChapters: audiobookPlan?.chapters.length || 0,
    });
    await input.onProgress?.({
      completedChunks: resumedSegments,
      totalChunks: chunks.length,
      message: resumedSegments > 0
        ? `Resuming at audio segment ${resumedSegments + 1} of ${chunks.length}.`
        : audiobookPlan
        ? `Preparing ${audiobookPlan.chapters.length} chapter${audiobookPlan.chapters.length === 1 ? "" : "s"} across ${chunks.length} audio segment${chunks.length === 1 ? "" : "s"}.`
        : `Preparing ${chunks.length} audio segment${chunks.length === 1 ? "" : "s"}.`
    });

    // Optional public-Space warmup (multi-chunk only). It costs one extra full inference and a
    // shared Space may route it to a different worker, so it is opt-in. The managed local server
    // performs one low-step warmup at process start instead of repeating it for every job.
    if (!isLocal && useRemoteWarmup() && chunks.length > 1 && uploadedReferencePath) {
      try {
        const warmupSubmission = await submitVoxCPM2Generation(
          baseUrl,
          input,
          uploadedReferencePath,
          "။",
          false,
          consistencySeed,
        );
        await fetchVoxCPM2Result(baseUrl, warmupSubmission.eventId, input, -1, chunks.length);
        await appendGenerationLog("warmup_completed", { jobId: input.jobId });
      } catch (error) {
        await appendGenerationLog("warmup_failed", { jobId: input.jobId, error: diagnosticError(error) });
      }
    }

    for (const [chunkIndex, chunk] of chunks.entries()) {
      if (chunkIndex < resumedSegments) continue;
      if (input.signal?.aborted) throw new GenerationCancelledError();
      const speechChunk = speechChunks[chunkIndex];
      const audiobookChunk = isAudiobookSpeechChunk(speechChunk) ? speechChunk : undefined;
      await appendGenerationLog("chunk_started", {
        jobId: input.jobId,
        chunk: chunkIndex + 1,
        chunks: chunks.length,
        characters: chunk.length,
        speechGraphemes: countSpeechGraphemes(chunk),
        estimatedSeconds: (
          countSpeechGraphemes(chunk) /
          REMOTE_TTS_CHUNK_POLICY.estimatedSpeechGraphemesPerSecond
        ).toFixed(2),
        chapter: audiobookChunk ? audiobookChunk.chapterIndex + 1 : 0,
        chapterTitle: audiobookChunk?.chapterTitle || "",
        chapterSegment: audiobookChunk ? audiobookChunk.chapterChunkIndex + 1 : 0,
      });
      await input.onProgress?.({
        completedChunks: chunkIndex,
        totalChunks: chunks.length,
        message: audiobookChunk && audiobookPlan
          ? `Generating chapter ${audiobookChunk.chapterIndex + 1} of ${audiobookPlan.chapters.length}, segment ${audiobookChunk.chapterChunkIndex + 1} of ${audiobookChunk.chapterChunkCount}.`
          : `Generating audio segment ${chunkIndex + 1} of ${chunks.length}.`
      });
      const logStageRetry = (stage: string) => async (error: unknown, attempt: number) => {
        await appendGenerationLog("chunk_retry", {
          jobId: input.jobId,
          chunk: chunkIndex + 1,
          chunks: chunks.length,
          stage,
          attempt,
          error: diagnosticError(error)
        });
      };

      // One full attempt: enqueue (POST, retry 429/503 only — an ambiguous timeout must not
      // re-enqueue), read the SAME event id (retry safe), download (idempotent), decode to PCM.
      const produceTake = async (takeIndex: number): Promise<PcmWavConversionResult> => {
        const takeSeed = alternateTakeSeed(consistencySeed, takeIndex);
        const submission = await withRetry(
          () => submitVoxCPM2Generation(baseUrl, input, uploadedReferencePath, chunk, isLocal, takeSeed),
          shouldRetrySubmit,
          SUBMIT_RETRY_ATTEMPTS,
          logStageRetry("submit")
        );
        const remoteAudioUrl = await withRetry(
          () => fetchVoxCPM2Result(baseUrl, submission.eventId, input, chunkIndex, chunks.length),
          shouldRetryHFError,
          2,
          logStageRetry("result")
        );
        const audio = await withRetry(() => downloadRemoteAudio(remoteAudioUrl, input.signal), shouldRetryHFError, 2, logStageRetry("download"));
        try {
          return await convertRemoteAudioToPcm24Wav(audio);
        } catch {
          throw new RemoteProviderError("Remote audio decode failed", {
            publicMessage: "VoxCPM2 returned an audio segment that could not be decoded into PCM WAV."
          });
        }
      };

      // Keep first takes deterministic across chunks. An alternate seed is allowed only for a
      // measured outlier, and can replace the stable take only when it is materially closer to the
      // immutable reference/first-take anchor plus the rolling accepted baseline.
      const consistencyContext = {
        reference: referenceTakeStats,
        accepted: acceptedTakeStats,
        // Compare active speech so natural pauses in the reference cannot trigger useless retries.
        // Exact reference text, when available, remains the stronger per-voice target.
        targetSpeechUnitsPerSecond:
          REMOTE_TTS_CHUNK_POLICY.estimatedActiveSpeechGraphemesPerSecond,
      };
      let converted = await produceTake(0);
      let selectedStats = buildVoiceTakeStats(chunk, measurePcm24Chunk(converted.wav));
      let selectedScore = voiceConsistencyScore(selectedStats, consistencyContext);
      let takeCount = 1;
      // Which take was KEPT - not how many were tried. A rejected candidate must not be recorded as
      // the stored take's seed, or the segment manifest describes audio it does not contain.
      let selectedTakeIndex = 0;
      for (
        let attempt = 1;
        attempt <= BADCASE_MAX_RETRIES && isVoiceConsistencyOutlier(selectedStats, consistencyContext);
        attempt += 1
      ) {
        await appendGenerationLog("chunk_consistency_retry", {
          jobId: input.jobId,
          chunk: chunkIndex + 1,
          chunks: chunks.length,
          attempt,
          seconds: selectedStats.seconds.toFixed(2),
          speechUnitsPerSecond: selectedStats.speechUnitsPerSecond.toFixed(2),
          activeSpeechUnitsPerSecond: selectedStats.activeSpeechUnitsPerSecond.toFixed(2),
          activeRmsDbfs: selectedStats.activeRmsDbfs.toFixed(2),
          pitchHz: selectedStats.pitchHz.toFixed(1),
          zeroCrossingRate: selectedStats.zeroCrossingRate.toFixed(4),
        });
        const candidate = await produceTake(attempt);
        const candidateStats = buildVoiceTakeStats(chunk, measurePcm24Chunk(candidate.wav));
        const candidateScore = voiceConsistencyScore(candidateStats, consistencyContext);
        takeCount += 1;
        const improved = candidateScore + 0.15 < selectedScore;
        await appendGenerationLog("chunk_consistency_retry_result", {
          jobId: input.jobId,
          chunk: chunkIndex + 1,
          chunks: chunks.length,
          attempt,
          improved,
          previousScore: selectedScore.toFixed(2),
          candidateScore: candidateScore.toFixed(2),
        });
        if (improved) {
          selectedTakeIndex = attempt;
          converted = candidate;
          selectedStats = candidateStats;
          selectedScore = candidateScore;
        } else {
          // A second alternate take after a non-improving candidate only multiplies model work.
          // Keep the deterministic selected take and stop; a later retry is justified only when
          // the preceding candidate measurably moved toward the acoustic baseline.
          break;
        }
      }
      // The log keeps every raw-take reason; the user is only told what survives mastering.
      const rawTakeReasons = consistencyOutlierReasons(selectedStats, consistencyContext);
      const consistencyFlags = audibleConsistencyFlags(selectedStats, consistencyContext);
      if (rawTakeReasons.length) {
        await appendGenerationLog("chunk_consistency_warning", {
          reasons: rawTakeReasons.join("; "),
          audible: consistencyFlags.join("; "),
          jobId: input.jobId,
          chunk: chunkIndex + 1,
          chunks: chunks.length,
          score: selectedScore.toFixed(2),
          speechUnitsPerSecond: selectedStats.speechUnitsPerSecond.toFixed(2),
          activeSpeechUnitsPerSecond: selectedStats.activeSpeechUnitsPerSecond.toFixed(2),
          pitchHz: selectedStats.pitchHz.toFixed(1),
        });
      }
      acceptedTakeStats.push(selectedStats);

      // Checkpoint: the take goes straight into the job's sidecar and the manifest is rewritten
      // (atomically) before the next chunk starts, so it survives whatever happens next.
      const chunkPath = path.join(segmentDir, rawFileFor(chunkIndex));
      await fs.writeFile(chunkPath, converted.wav);
      audioChunkPaths.push(chunkPath);
      checkpoint.segments.push(
        storedSegmentFor(
          chunkIndex,
          speechChunk,
          alternateTakeSeed(consistencySeed, selectedTakeIndex),
          selectedStats.seconds,
          consistencyFlags,
        ),
      );
      await writeSegmentManifest(checkpoint);
      remoteFormats.add(converted.remoteFormat);
      await appendGenerationLog("chunk_completed", {
        jobId: input.jobId,
        chunk: chunkIndex + 1,
        chunks: chunks.length,
        remoteFormat: converted.remoteFormat,
        pcmWavBytes: converted.wav.length,
        seconds: selectedStats.seconds.toFixed(2),
        speechUnitsPerSecond: selectedStats.speechUnitsPerSecond.toFixed(2),
        activeSpeechUnitsPerSecond: selectedStats.activeSpeechUnitsPerSecond.toFixed(2),
        activeRmsDbfs: selectedStats.activeRmsDbfs.toFixed(2),
        pitchHz: selectedStats.pitchHz.toFixed(1),
        pitchConfidence: selectedStats.pitchConfidence.toFixed(3),
        zeroCrossingRate: selectedStats.zeroCrossingRate.toFixed(4),
        dynamicsDb: selectedStats.dynamicsDb.toFixed(2),
        consistencyScore: selectedScore.toFixed(2),
        takesEvaluated: takeCount,
      });
      await input.onProgress?.({
        completedChunks: chunkIndex + 1,
        totalChunks: chunks.length,
        message: audiobookChunk && audiobookPlan
          ? `Completed chapter ${audiobookChunk.chapterIndex + 1}, segment ${audiobookChunk.chapterChunkIndex + 1} of ${audiobookChunk.chapterChunkCount}.`
          : `Generated audio segment ${chunkIndex + 1} of ${chunks.length}.`
      });
    }

    // Last cheap exit before mastering, which has no request in flight for a cancel to abort.
    if (input.signal?.aborted) throw new GenerationCancelledError();
    const format = "wav";
    const filename = sanitizeFilename(`${outputStem}.wav`);
    const audioFilePath = safeJoin(outputsDir, filename);
    await appendGenerationLog("merge_started", {
      jobId: input.jobId,
      chunks: chunks.length,
      format,
      encoding: "pcm_s24le"
    });

    // QA-only: when THALIKA_KEEP_RAW_OUTPUT is set, keep an un-mastered sibling merged from the
    // SAME chunks (no trim, no normalize) so History can A/B the mastering on identical content.
    let rawAudioFile: string | undefined;
    if (keepRawOutput()) {
      rawAudioFile = sanitizeFilename(`${outputStem}_raw.wav`);
      await mergeWavFiles(
        [...audioChunkPaths],
        safeJoin(outputsDir, rawAudioFile),
        targetPausesFor(speechChunks),
      );
    }

    // Mastering edits its inputs in place, and the checkpointed takes must stay unprocessed (a
    // segment redo or a later resume re-masters from them), so it works on copies.
    const workingPaths: string[] = [];
    for (const [index, takePath] of audioChunkPaths.entries()) {
      const workingPath = path.join(temporaryDir, `chunk-${index}.wav`);
      await fs.copyFile(takePath, workingPath);
      workingPaths.push(workingPath);
    }
    // Mastering (trim -> level -> boundary fades -> merge -> peak) is the shared chain in
    // audio-mastering.ts; a segment redo runs the very same code over the same stored takes.
    const mastering = await masterSpeechChunks(workingPaths, speechChunks, audioFilePath);
    const masteredChunkDurationsSeconds = mastering.masteredChunkDurationsSeconds;
    const insertedPauses = mastering.insertedPauses;
    await appendGenerationLog("chunk_loudness_matched", {
      jobId: input.jobId,
      adjustmentsDb: mastering.loudnessAdjustments.map((value) => value.toFixed(2)).join(","),
    });
    await appendGenerationLog("chunk_boundaries_smoothed", {
      jobId: input.jobId,
      fadeInSamples: mastering.boundaryFades.map((item) => item.fadeInSamples).join(","),
      fadeOutSamples: mastering.boundaryFades.map((item) => item.fadeOutSamples).join(","),
    });
    await appendGenerationLog("chunk_pauses_compensated", {
      jobId: input.jobId,
      targetPausesMilliseconds: mastering.targetPauses.join(","),
      insertedPausesMilliseconds: insertedPauses.map((value) => value.toFixed(2)).join(","),
    });
    checkpoint.status = "complete";
    checkpoint.masterFile = filename;
    await writeSegmentManifest(checkpoint);
    const pruned = await pruneSegmentDirs();
    if (pruned.length) {
      await appendGenerationLog("segment_takes_pruned", { jobId: input.jobId, removed: pruned.join(",") });
    }
    let audiobookManifestFile: string | undefined;
    let audiobookChapters: AudiobookChapterMarker[] | undefined;
    if (audiobookPlan) {
      const audiobookSpeechChunks = speechChunks.filter(isAudiobookSpeechChunk);
      audiobookChapters = buildAudiobookChapterMarkers(
        audiobookSpeechChunks,
        masteredChunkDurationsSeconds,
        insertedPauses,
      );
      audiobookManifestFile = sanitizeFilename(`${outputStem}.chapters.json`);
      await fs.writeFile(
        safeJoin(outputsDir, audiobookManifestFile),
        JSON.stringify(
          buildAudiobookManifest({
            title: input.title,
            masterFile: filename,
            narrateChapterTitles: audiobookPlan.narrateChapterTitles,
            chapters: audiobookChapters,
          }),
          null,
          2,
        ),
        "utf8",
      );
    }
    await appendGenerationLog("generation_completed", {
      jobId: input.jobId,
      chunks: chunks.length,
      filename,
      format,
      rawCopy: Boolean(rawAudioFile),
      productionMode,
      audiobookChapters: audiobookChapters?.length || 0,
      audiobookManifestFile: audiobookManifestFile || "",
    });
    result = {
      filename,
      audioFilePath,
      format,
      localAudioUrl: `/api/audio/${filename}`,
      rawAudioFile,
      audiobookManifestFile,
      audiobookChapters,
      metadata: {
        inferenceBackend: isLocal ? "local-voxcpm2" : "huggingface-space",
        remoteBaseUrl: baseUrl,
        remoteFormats: [...remoteFormats].join(","),
        outputEncoding: "pcm_s24le",
        outputSampleRate: 48_000,
        outputChannels: 1,
        outputBitDepth: 24,
        pausePolicy: audiobookPlan ? "punctuation-and-chapter-aware" : "punctuation-aware",
        boundarySmoothing: "active-edge-10ms",
        existingEdgeSilenceCompensated: true,
        mode: uploadedReferencePath ? "voxcpm2-strict-reference-cloning" : "voxcpm2-voice-design",
        cloneMode: input.cloneMode || "high_fidelity",
        cloneStrength: input.cloneStrength ?? 2,
        denoiseReference: input.denoiseReference ?? false,
        normalizeText: input.normalizeText ?? true,
        // The transcript never reaches the model; it only anchors the local pace/consistency check.
        referenceTranscriptUsed: false,
        styleSource: uploadedReferencePath ? "reference-audio" : "voice-description",
        controlPromptApplied: !uploadedReferencePath && Boolean(input.voiceDescription?.trim()),
        chunkedGeneration: chunks.length > 1,
        chunkCount: chunks.length,
        productionMode,
        audiobookChapterCount: audiobookChapters?.length || 0,
        audiobookChapterTitlesNarrated: audiobookPlan?.narrateChapterTitles ?? false,
        chunkPolicy: "adaptive-semantic-duration",
        chunkMinimumSeconds: REMOTE_TTS_CHUNK_POLICY.minimumSeconds,
        chunkTargetSeconds: REMOTE_TTS_CHUNK_POLICY.targetSeconds,
        chunkSoftMaximumSeconds: REMOTE_TTS_CHUNK_POLICY.softMaximumSeconds,
        chunkHardMaximumSeconds: REMOTE_TTS_CHUNK_POLICY.hardMaximumSeconds,
        chunkEstimatedGraphemesPerSecond:
          REMOTE_TTS_CHUNK_POLICY.estimatedSpeechGraphemesPerSecond,
        chunkEstimatedActiveGraphemesPerSecond:
          REMOTE_TTS_CHUNK_POLICY.estimatedActiveSpeechGraphemesPerSecond,
        chunkEstimatedDurations: speechChunks
          .map(
            (chunk) =>
              countSpeechGraphemes(chunk.text) /
              REMOTE_TTS_CHUNK_POLICY.estimatedSpeechGraphemesPerSecond,
          )
          .map((seconds) => seconds.toFixed(2))
          .join(","),
        deterministicChunks: isLocal,
        consistencySeed: isLocal ? consistencySeed : 0,
        consistencySelection: "reference-anchored-pace-pitch-dynamics",
        chunkLoudnessMatched: true,
        originalCharacters: input.script.length,
        timeoutMs: getHFRequestTimeout(),
        inferenceTimeoutMs: getHFInferenceTimeout()
      }
    };
  } catch (error) {
    if (isCancellation(error)) {
      await appendGenerationLog("generation_cancelled", { jobId: input.jobId, chunks: chunks.length });
      throw new GenerationCancelledError();
    }
    await appendGenerationLog("generation_failed", {
      jobId: input.jobId,
      chunks: chunks.length,
      error: diagnosticError(error),
      publicMessage: normalizeVoxCPM2Error(error)
    });
    throw error;
  } finally {
    await fs.rm(temporaryDir, { recursive: true, force: true });
  }

  if (!result) throw new Error("VoxCPM2 generation completed without a local audio result.");
  return result;
}

export const voxcpm2Provider: TTSProvider = {
  id: "voxcpm2",
  name: "VoxCPM2",
  async generate(input) {
    try {
      return await generateRemote(input);
    } catch (error) {
      if (isCancellation(error)) throw error;
      throw new RemoteProviderError("VoxCPM2 remote inference failed", {
        publicMessage: normalizeVoxCPM2Error(error)
      });
    }
  }
};
