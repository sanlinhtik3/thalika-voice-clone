export const MAX_SCRIPT_CHARACTERS = 50000;
export const MAX_VOICE_DESCRIPTION_CHARACTERS = 1000;

function positiveEnvironmentNumber(name: string, fallback: number) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

// These defaults are calibrated from completed local Burmese generations rather than model context
// capacity. They keep most takes near 35 seconds while allowing a complete sentence to reach 60.
// Long paragraphs are still re-anchored to the same reference at each semantic chunk boundary.
const minimumSeconds = positiveEnvironmentNumber("VOXCPM_CHUNK_MIN_SECONDS", 20);
const targetSeconds = Math.max(
  minimumSeconds,
  positiveEnvironmentNumber("VOXCPM_CHUNK_TARGET_SECONDS", 35),
);
const softMaximumSeconds = Math.max(
  targetSeconds,
  positiveEnvironmentNumber("VOXCPM_CHUNK_SOFT_MAX_SECONDS", 45),
);
const hardMaximumSeconds = Math.max(
  softMaximumSeconds,
  positiveEnvironmentNumber("VOXCPM_CHUNK_HARD_MAX_SECONDS", 60),
);

export const REMOTE_TTS_CHUNK_POLICY = {
  minimumSeconds,
  targetSeconds,
  softMaximumSeconds,
  hardMaximumSeconds,
  estimatedSpeechGraphemesPerSecond: positiveEnvironmentNumber(
    "VOXCPM_SPEECH_GRAPHEMES_PER_SECOND",
    12.5,
  ),
  estimatedActiveSpeechGraphemesPerSecond: positiveEnvironmentNumber(
    "VOXCPM_ACTIVE_SPEECH_GRAPHEMES_PER_SECOND",
    16,
  ),
} as const;
