import assert from "node:assert/strict";
import test from "node:test";
import { encodePcm24Wav, measurePcm24Chunk } from "../src/lib/audio-utils";
import {
  buildVoiceTakeStats,
  audibleConsistencyFlags,
  consistencyOutlierReasons,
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

test("a flagged take says why, in words a listener can check against the audio", () => {
  const text = "မြန်မာအသံကို သဘာဝကျကျ ပြောပါမည်။";
  const anchor = buildVoiceTakeStats(text, measurePcm24Chunk(sine(180, 2)));
  const context = { accepted: [anchor], targetSpeechUnitsPerSecond: anchor.speechUnitsPerSecond };

  assert.deepEqual(consistencyOutlierReasons(buildVoiceTakeStats(text, measurePcm24Chunk(sine(185, 2))), context), []);
  assert.ok(consistencyOutlierReasons(buildVoiceTakeStats(text, measurePcm24Chunk(sine(310, 2))), context).includes("higher pitch"));
  // Same text in half the time: the take is rushed.
  const rushed = consistencyOutlierReasons(buildVoiceTakeStats(text, measurePcm24Chunk(sine(180, 1))), context);
  assert.ok(rushed.some((reason) => /faster$/.test(reason)), rushed.join("; "));
});

test("the retry decision and the user-facing flag can never disagree", () => {
  const text = "မြန်မာအသံကို သဘာဝကျကျ ပြောပါမည်။";
  const anchor = buildVoiceTakeStats(text, measurePcm24Chunk(sine(180, 2)));
  const context = { accepted: [anchor], targetSpeechUnitsPerSecond: anchor.speechUnitsPerSecond };
  for (const take of [sine(185, 2), sine(310, 2), sine(180, 1), sineWithSilence(180, 0.3, 8)]) {
    const stats = buildVoiceTakeStats(text, measurePcm24Chunk(take));
    assert.equal(isVoiceConsistencyOutlier(stats, context), consistencyOutlierReasons(stats, context).length > 0);
  }
});

test("a level difference mastering will level out is not shown to the user; a bigger one is", () => {
  const text = "မြန်မာအသံကို သဘာဝကျကျ ပြောပါမည်။";
  const loud = (amplitude: number) => {
    const samples = new Float32Array(96_000);
    for (let index = 0; index < samples.length; index += 1) samples[index] = Math.sin((2 * Math.PI * 180 * index) / 48_000) * amplitude;
    return buildVoiceTakeStats(text, measurePcm24Chunk(encodePcm24Wav([samples], 48_000)));
  };
  const context = { accepted: [loud(0.35)], targetSpeechUnitsPerSecond: loud(0.35).speechUnitsPerSecond };
  const fiveDbQuieter = loud(0.35 * 10 ** (-5 / 20));
  assert.ok(consistencyOutlierReasons(fiveDbQuieter, context).some((reason) => /quieter/.test(reason)), "still a raw-take retry reason");
  assert.deepEqual(audibleConsistencyFlags(fiveDbQuieter, context), [], "mastering levels 5 dB; nothing audible to report");
  const tenDbQuieter = loud(0.35 * 10 ** (-10 / 20));
  assert.ok(audibleConsistencyFlags(tenDbQuieter, context).some((reason) => /quieter/.test(reason)), "beyond the leveling budget it is audible");
});

test("a drifted first chunk no longer drags later chunks toward it when the reference is known", () => {
  const text = "မြန်မာအသံကို သဘာဝကျကျ ပြောပါမည်။";
  const take = (hz: number) => buildVoiceTakeStats(text, measurePcm24Chunk(sine(hz, 2)));
  const reference = take(180);
  const badFirstChunk = take(260); // the first segment came out ~6 semitones high
  const context = { reference, accepted: [badFirstChunk], targetSpeechUnitsPerSecond: reference.speechUnitsPerSecond };

  // Old behaviour anchored to the first chunk: a take matching the real voice was the "outlier".
  assert.deepEqual(audibleConsistencyFlags(take(182), context), [], "a take in the real voice is consistent");
  assert.ok(audibleConsistencyFlags(take(262), context).includes("higher pitch"), "a take repeating the drift is caught");
});

test("an unmeasurable reference falls back to the first chunk as before", () => {
  const text = "မြန်မာအသံကို သဘာဝကျကျ ပြောပါမည်။";
  const take = (hz: number) => buildVoiceTakeStats(text, measurePcm24Chunk(sine(hz, 2)));
  const silentReference = { ...take(180), pitchHz: 0, pitchConfidence: 0 };
  const context = { reference: silentReference, accepted: [take(180)], targetSpeechUnitsPerSecond: take(180).speechUnitsPerSecond };
  assert.ok(audibleConsistencyFlags(take(300), context).includes("higher pitch"));
});
