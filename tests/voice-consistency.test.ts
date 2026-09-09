import assert from "node:assert/strict";
import test from "node:test";
import { encodePcm24Wav, measurePcm24Chunk } from "../src/lib/audio-utils";
import {
  buildVoiceTakeStats,
  isVoiceConsistencyOutlier,
  voiceConsistencyScore,
} from "../src/lib/voice-consistency";

function sine(frequency: number, seconds: number) {
  const sampleRate = 48_000;
  const samples = new Float32Array(Math.round(sampleRate * seconds));
  for (let index = 0; index < samples.length; index += 1) {
    samples[index] = Math.sin((2 * Math.PI * frequency * index) / sampleRate) * 0.35;
  }
  return encodePcm24Wav([samples], sampleRate);
}

function sineWithSilence(frequency: number, activeSeconds: number, totalSeconds: number) {
  const sampleRate = 48_000;
  const samples = new Float32Array(Math.round(sampleRate * totalSeconds));
  const activeSamples = Math.round(sampleRate * activeSeconds);
  for (let index = 0; index < activeSamples; index += 1) {
    samples[index] = Math.sin((2 * Math.PI * frequency * index) / sampleRate) * 0.35;
  }
  return encodePcm24Wav([samples], sampleRate);
}

test("pitch-aware scoring prefers a take near the immutable anchor", () => {
  const text = "မြန်မာအသံကို သဘာဝကျကျ ပြောပါမည်။";
  const anchor = buildVoiceTakeStats(text, measurePcm24Chunk(sine(180, 2)));
  const matching = buildVoiceTakeStats(text, measurePcm24Chunk(sine(185, 2)));
  const drifted = buildVoiceTakeStats(text, measurePcm24Chunk(sine(310, 2)));
  const context = { accepted: [anchor], targetSpeechUnitsPerSecond: anchor.speechUnitsPerSecond };

  assert.ok(voiceConsistencyScore(matching, context) < voiceConsistencyScore(drifted, context));
  assert.equal(isVoiceConsistencyOutlier(matching, context), false);
  assert.equal(isVoiceConsistencyOutlier(drifted, context), true);
});

test("reference transcript pace can reject a bad first take before it anchors the job", () => {
  const text = "တူညီသောအသံနှုန်းကို ထိန်းသိမ်းထားမည်။";
  const reference = buildVoiceTakeStats(text, measurePcm24Chunk(sine(180, 2)));
  const slowTake = buildVoiceTakeStats(text, measurePcm24Chunk(sine(180, 4)));

  assert.equal(isVoiceConsistencyOutlier(slowTake, { reference, accepted: [], targetSpeechUnitsPerSecond: 7 }), true);
});

test("natural reference pauses do not make a matching active pace look inconsistent", () => {
  const text = "လူပြောသံတွင် သဘာဝကျသော ခဏရပ်နားမှုများ ရှိနိုင်သည်။";
  const reference = buildVoiceTakeStats(
    text,
    measurePcm24Chunk(sineWithSilence(180, 2, 4)),
  );
  const matchingTake = buildVoiceTakeStats(text, measurePcm24Chunk(sine(180, 2)));

  assert.ok(reference.speechUnitsPerSecond < matchingTake.speechUnitsPerSecond);
  assert.ok(
    Math.abs(
      reference.activeSpeechUnitsPerSecond - matchingTake.activeSpeechUnitsPerSecond,
    ) < 0.5,
  );
  assert.equal(
    isVoiceConsistencyOutlier(matchingTake, {
      reference,
      accepted: [],
      targetSpeechUnitsPerSecond: matchingTake.activeSpeechUnitsPerSecond,
    }),
    false,
  );
});
