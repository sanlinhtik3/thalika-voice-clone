import type { PcmChunkMetrics } from "./audio-utils";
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

function anchorForAcoustics(context: VoiceConsistencyContext) {
  if (context.accepted[0]) return context.accepted[0];
  if (context.reference?.pitchConfidence && context.reference.pitchConfidence >= MINIMUM_PITCH_CONFIDENCE) {
    return context.reference;
  }
  return undefined;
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

export function isVoiceConsistencyOutlier(stats: VoiceTakeStats, context: VoiceConsistencyContext) {
  if (!Number.isFinite(stats.activeSpeechUnitsPerSecond) || !Number.isFinite(stats.activeRmsDbfs)) {
    return true;
  }
  if (stats.seconds > 6 && stats.activeRatio < 0.08) return true;

  const rollingPace = median(context.accepted.map((item) => item.activeSpeechUnitsPerSecond));
  const referencePace = context.reference?.activeSpeechUnitsPerSecond;
  const anchorPace = context.accepted[0]?.activeSpeechUnitsPerSecond;
  const expectedPace = Number.isFinite(referencePace) && referencePace! > 0
    ? referencePace
    : context.targetSpeechUnitsPerSecond;
  const paceTarget = median(
    [rollingPace, anchorPace, expectedPace].filter((value): value is number => value !== undefined),
  );
  if (paceTarget && ratio(stats.activeSpeechUnitsPerSecond, paceTarget) > MAX_PACE_RATIO) return true;

  const rollingLevel = median(context.accepted.map((item) => item.activeRmsDbfs));
  if (rollingLevel !== undefined && Math.abs(stats.activeRmsDbfs - rollingLevel) > MAX_LEVEL_DELTA_DB) return true;

  const acousticAnchor = anchorForAcoustics(context);
  if (!acousticAnchor) return false;
  if (
    stats.pitchConfidence >= MINIMUM_PITCH_CONFIDENCE &&
    acousticAnchor.pitchConfidence >= MINIMUM_PITCH_CONFIDENCE &&
    ratio(stats.pitchHz, acousticAnchor.pitchHz) > MAX_PITCH_RATIO
  ) {
    return true;
  }
  const generatedAnchor = context.accepted[0];
  return (
    Math.abs(stats.zeroCrossingRate - acousticAnchor.zeroCrossingRate) > MAX_ZERO_CROSSING_DELTA ||
    (generatedAnchor !== undefined &&
      Math.abs(stats.activeRatio - generatedAnchor.activeRatio) > MAX_ACTIVE_RATIO_DELTA) ||
    Math.abs(stats.dynamicsDb - acousticAnchor.dynamicsDb) > MAX_DYNAMICS_DELTA_DB
  );
}
