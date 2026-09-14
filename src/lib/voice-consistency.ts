import { CHUNK_LEVEL_MAX_ADJUSTMENT_DB, type PcmChunkMetrics } from "./audio-utils";
import { countSpeechGraphemes } from "./script-chunker";

export interface VoiceTakeStats extends PcmChunkMetrics {
  seconds: number;
  speechUnitsPerSecond: number;
  activeSpeechUnitsPerSecond: number;
}

export interface VoiceConsistencyContext {
  reference?: VoiceTakeStats;
  accepted: VoiceTakeStats[];
  targetSpeechUnitsPerSecond?: number;
}

const MINIMUM_PITCH_CONFIDENCE = 0.2;
const MAX_PACE_RATIO = 1.32;
const MAX_LEVEL_DELTA_DB = 4;
const MAX_PITCH_RATIO = 1.3;
const MAX_ZERO_CROSSING_DELTA = 0.08;
const MAX_ACTIVE_RATIO_DELTA = 0.28;
const MAX_DYNAMICS_DELTA_DB = 6;

function median(values: number[]) {
  const finite = values.filter(Number.isFinite).sort((left, right) => left - right);
  if (finite.length === 0) return undefined;
  const middle = Math.floor(finite.length / 2);
  return finite.length % 2 ? finite[middle] : (finite[middle - 1] + finite[middle]) / 2;
}

function ratio(left: number, right: number) {
  if (!(left > 0) || !(right > 0)) return 1;
  return Math.max(left / right, right / left);
}

// A reference counts as measurable when most of its loud frames are clearly voiced. Measured
// references score 0.88-1.00; below this the clip is too noisy or breathy to judge a take against.
const REFERENCE_MINIMUM_VOICED_SHARE = 0.5;

/**
 * The voice a take's pitch, brightness and dynamics are judged against.
 *
 * The REFERENCE comes first: it is the voice being cloned. Previously the first generated chunk won
 * whenever it existed, so a bad first chunk became the standard every later chunk was pulled
 * toward - the "first segment sounds wrong and the rest drift" pattern - and the reference was only
 * ever consulted for chunk 1 (and never for M4A references, which could not be decoded at all).
 * Measured before switching: across five real clones the take-to-reference distance stayed far
 * inside every threshold (pitch <=1.15x vs 1.30, brightness <=0.007 vs 0.08, dynamics <=0.94 dB vs
 * 6), phone-recorded M4A references included, so anchoring to the reference adds no false retries
 * on that data. The first chunk remains the fallback when the reference cannot be measured.
 * Pausing (activeRatio) is still compared with the first chunk: a reference's natural pauses are
 * not a target for generated speech.
 */
function anchorForAcoustics(context: VoiceConsistencyContext) {
  const reference = context.reference;
  if (reference && reference.pitchHz > 0 && reference.pitchConfidence >= REFERENCE_MINIMUM_VOICED_SHARE) {
    return reference;
  }
  return context.accepted[0];
}

export function buildVoiceTakeStats(text: string, metrics: PcmChunkMetrics): VoiceTakeStats {
  const speechUnits = countSpeechGraphemes(text);
  const activeSeconds = metrics.durationSeconds * metrics.activeRatio;
  return {
    ...metrics,
    seconds: metrics.durationSeconds,
    speechUnitsPerSecond: metrics.durationSeconds > 0 ? speechUnits / metrics.durationSeconds : Infinity,
    activeSpeechUnitsPerSecond: activeSeconds > 0 ? speechUnits / activeSeconds : Infinity,
  };
}

export function voiceConsistencyScore(stats: VoiceTakeStats, context: VoiceConsistencyContext) {
  if (!Number.isFinite(stats.activeSpeechUnitsPerSecond) || !Number.isFinite(stats.activeRmsDbfs)) {
    return Infinity;
  }

  let score = 0;
  const rollingPace = median(context.accepted.map((item) => item.activeSpeechUnitsPerSecond));
  const referencePace = context.reference?.activeSpeechUnitsPerSecond;
  const anchorPace = context.accepted[0]?.activeSpeechUnitsPerSecond;
  const expectedPace = Number.isFinite(referencePace) && referencePace! > 0
    ? referencePace
    : context.targetSpeechUnitsPerSecond;
  const paceTarget = median(
    [rollingPace, anchorPace, expectedPace].filter((value): value is number => value !== undefined),
  );
  if (paceTarget && paceTarget > 0) {
    score += Math.abs(Math.log(stats.activeSpeechUnitsPerSecond / paceTarget)) * 10;
  }

  const rollingLevel = median(context.accepted.map((item) => item.activeRmsDbfs));
  if (rollingLevel !== undefined) score += Math.abs(stats.activeRmsDbfs - rollingLevel) / 3;

  const acousticAnchor = anchorForAcoustics(context);
  if (acousticAnchor) {
    if (
      stats.pitchConfidence >= MINIMUM_PITCH_CONFIDENCE &&
      acousticAnchor.pitchConfidence >= MINIMUM_PITCH_CONFIDENCE &&
      stats.pitchHz > 0 &&
      acousticAnchor.pitchHz > 0
    ) {
      score += Math.abs(Math.log2(stats.pitchHz / acousticAnchor.pitchHz)) * 8;
    }
    score += Math.abs(stats.zeroCrossingRate - acousticAnchor.zeroCrossingRate) * 12;
    score += Math.abs(stats.dynamicsDb - acousticAnchor.dynamicsDb) / 4;
  }
  const generatedAnchor = context.accepted[0];
  if (generatedAnchor) {
    score += Math.abs(stats.activeRatio - generatedAnchor.activeRatio) * 4;
  }

  if (stats.activeRatio < 0.12) score += 20;
  if (stats.pitchConfidence < 0.12) score += 4;
  return score;
}

/**
 * Why a take stands out from the voice it is supposed to continue, in words a listener can check.
 * Empty when the take is consistent. isVoiceConsistencyOutlier is exactly "any reason at all", so
 * the retry decision and what the user is told can never disagree.
 */
export function consistencyOutlierReasons(
  stats: VoiceTakeStats,
  context: VoiceConsistencyContext,
  options: { levelToleranceDb?: number } = {},
): string[] {
  if (!Number.isFinite(stats.activeSpeechUnitsPerSecond) || !Number.isFinite(stats.activeRmsDbfs)) {
    return ["no measurable speech"];
  }
  const reasons: string[] = [];
  if (stats.seconds > 6 && stats.activeRatio < 0.08) reasons.push("mostly silence");

  const rollingPace = median(context.accepted.map((item) => item.activeSpeechUnitsPerSecond));
  const referencePace = context.reference?.activeSpeechUnitsPerSecond;
  const anchorPace = context.accepted[0]?.activeSpeechUnitsPerSecond;
  const expectedPace = Number.isFinite(referencePace) && referencePace! > 0
    ? referencePace
    : context.targetSpeechUnitsPerSecond;
  const paceTarget = median(
    [rollingPace, anchorPace, expectedPace].filter((value): value is number => value !== undefined),
  );
  if (paceTarget && ratio(stats.activeSpeechUnitsPerSecond, paceTarget) > MAX_PACE_RATIO) {
    const percent = Math.round((ratio(stats.activeSpeechUnitsPerSecond, paceTarget) - 1) * 100);
    reasons.push(stats.activeSpeechUnitsPerSecond > paceTarget ? `about ${percent}% faster` : `about ${percent}% slower`);
  }

  const rollingLevel = median(context.accepted.map((item) => item.activeRmsDbfs));
  const levelTolerance = options.levelToleranceDb ?? MAX_LEVEL_DELTA_DB;
  if (rollingLevel !== undefined && Math.abs(stats.activeRmsDbfs - rollingLevel) > levelTolerance) {
    const delta = Math.round(Math.abs(stats.activeRmsDbfs - rollingLevel));
    reasons.push(stats.activeRmsDbfs > rollingLevel ? `${delta} dB louder` : `${delta} dB quieter`);
  }

  const acousticAnchor = anchorForAcoustics(context);
  if (!acousticAnchor) return reasons;
  if (
    stats.pitchConfidence >= MINIMUM_PITCH_CONFIDENCE &&
    acousticAnchor.pitchConfidence >= MINIMUM_PITCH_CONFIDENCE &&
    ratio(stats.pitchHz, acousticAnchor.pitchHz) > MAX_PITCH_RATIO
  ) {
    reasons.push(stats.pitchHz > acousticAnchor.pitchHz ? "higher pitch" : "lower pitch");
  }
  if (Math.abs(stats.zeroCrossingRate - acousticAnchor.zeroCrossingRate) > MAX_ZERO_CROSSING_DELTA) {
    reasons.push(stats.zeroCrossingRate > acousticAnchor.zeroCrossingRate ? "brighter, harsher tone" : "duller, muffled tone");
  }
  const generatedAnchor = context.accepted[0];
  if (generatedAnchor !== undefined && Math.abs(stats.activeRatio - generatedAnchor.activeRatio) > MAX_ACTIVE_RATIO_DELTA) {
    reasons.push(stats.activeRatio < generatedAnchor.activeRatio ? "much more pausing" : "much less pausing");
  }
  if (Math.abs(stats.dynamicsDb - acousticAnchor.dynamicsDb) > MAX_DYNAMICS_DELTA_DB) {
    reasons.push(stats.dynamicsDb > acousticAnchor.dynamicsDb ? "more uneven loudness" : "flatter delivery");
  }
  return reasons;
}

/**
 * What a LISTENER would still hear in the finished master. The raw-take reasons above also decide
 * retries, but mastering levels every segment by up to CHUNK_LEVEL_MAX_ADJUSTMENT_DB, so a take that
 * is "4 dB quieter" raw is inaudibly different afterwards. Telling the user so was a false alarm
 * (observed right after a redo). Level only counts once it exceeds what mastering can correct.
 */
export function audibleConsistencyFlags(stats: VoiceTakeStats, context: VoiceConsistencyContext) {
  return consistencyOutlierReasons(stats, context, { levelToleranceDb: CHUNK_LEVEL_MAX_ADJUSTMENT_DB });
}

export function isVoiceConsistencyOutlier(stats: VoiceTakeStats, context: VoiceConsistencyContext) {
  return consistencyOutlierReasons(stats, context).length > 0;
}
