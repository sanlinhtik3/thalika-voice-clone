import assert from "node:assert/strict";
import test from "node:test";
import {
  countSpeechGraphemes,
  splitScriptForAdaptiveSpeech,
  splitScriptForSpeech,
  splitScriptIntoChunks,
} from "../src/lib/script-chunker";

test("Burmese hard splits never start with an orphaned combining mark", () => {
  const script = "ကောင်းမွန်သောမြန်မာအသံစနစ်ကိုတည်ဆောက်ကြမည်";
  const chunks = splitScriptIntoChunks(script, 4);

  assert.ok(chunks.length > 1);
  assert.equal(chunks.join(""), script);
  assert.ok(chunks.every((chunk) => !/^\p{M}/u.test(chunk)));
  assert.ok(chunks.every((chunk) => countSpeechGraphemes(chunk) <= 4));
});

test("paragraph boundaries remain separate and receive a longer pause", () => {
  const chunks = splitScriptForSpeech("ပထမစာပိုဒ်။\n\nဒုတိယစာပိုဒ်။", 80);

  assert.equal(chunks.length, 2);
  assert.equal(chunks[0].paragraphIndex, 0);
  assert.equal(chunks[0].pauseAfterMs, 420);
  assert.equal(chunks[1].paragraphIndex, 1);
});

test("oversized Burmese clauses are split by graphemes within the configured limit", () => {
  const script = "မြန်မာအသံနည်းပညာ၊သဘာဝကျသောလေယူလေသိမ်း၊တည်ငြိမ်သောအသံအရည်အသွေး။";
  const chunks = splitScriptForSpeech(script, 8);

  assert.ok(chunks.length > 2);
  assert.ok(chunks.every((chunk) => countSpeechGraphemes(chunk.text) <= 8));
});

const adaptiveTestPolicy = {
  minimumSeconds: 20,
  targetSeconds: 30,
  softMaximumSeconds: 45,
  hardMaximumSeconds: 60,
  estimatedSpeechGraphemesPerSecond: 1,
};

test("adaptive chunking groups complete sentences nearest the duration target", () => {
  const sentence = (character: string) => `${character.repeat(14)}။`;
  const chunks = splitScriptForAdaptiveSpeech(
    [sentence("a"), sentence("b"), sentence("c"), sentence("d")].join(" "),
    adaptiveTestPolicy,
  );

  assert.deepEqual(chunks.map((chunk) => countSpeechGraphemes(chunk.text)), [28, 28]);
  assert.ok(chunks.every((chunk) => /[။.!?]$/u.test(chunk.text)));
});

test("adaptive chunking balances the final sentence instead of leaving a short tail", () => {
  const sentence = (character: string, count: number) => `${character.repeat(count)}။`;
  const chunks = splitScriptForAdaptiveSpeech(
    [
      sentence("a", 15),
      sentence("b", 14),
      sentence("c", 15),
      sentence("d", 14),
    ].join(" "),
    adaptiveTestPolicy,
  );

  assert.deepEqual(chunks.map((chunk) => countSpeechGraphemes(chunk.text)), [29, 29]);
});

test("adaptive chunking keeps a short semantic start instead of exceeding the hard ceiling", () => {
  const chunks = splitScriptForAdaptiveSpeech(
    `${"a".repeat(15)}။ ${"b".repeat(50)}။`,
    adaptiveTestPolicy,
  );

  assert.deepEqual(chunks.map((chunk) => countSpeechGraphemes(chunk.text)), [15, 50]);
  assert.ok(chunks.every((chunk) => countSpeechGraphemes(chunk.text) <= 60));
});

test("adaptive chunking only hard-splits a sentence that exceeds the maximum duration", () => {
  const chunks = splitScriptForAdaptiveSpeech("က".repeat(125), adaptiveTestPolicy);

  assert.deepEqual(chunks.map((chunk) => countSpeechGraphemes(chunk.text)), [60, 60, 5]);
  assert.equal(chunks.map((chunk) => chunk.text).join(""), "က".repeat(125));
});

test("decimals, grouped numbers, times and URLs are never split or re-spaced", () => {
  const policy = {
    minimumSeconds: 1,
    targetSeconds: 1.5,
    softMaximumSeconds: 2,
    hardMaximumSeconds: 60,
    estimatedSpeechGraphemesPerSecond: 12.5,
  };
  for (const token of ["$3.5", "1,250.75", "3:15", "example.com", "v2.1.0"]) {
    const script = `ဈေးနှုန်းက ${token} ဖြစ်တယ်။ နောက်တစ်ကြောင်း ဖြစ်တယ်။`;
    const joined = splitScriptForAdaptiveSpeech(script, policy).map((chunk) => chunk.text).join(" ");
    assert.ok(joined.includes(token), `"${token}" must survive intact, got: ${joined}`);
  }
});

test("a Latin full stop followed by a space still ends a sentence", () => {
  const chunks = splitScriptForAdaptiveSpeech("First sentence here. Second sentence here.", {
    minimumSeconds: 0.1,
    targetSeconds: 0.2,
    softMaximumSeconds: 0.3,
    hardMaximumSeconds: 60,
    estimatedSpeechGraphemesPerSecond: 12.5,
  });
  assert.deepEqual(chunks.map((chunk) => chunk.text), ["First sentence here.", "Second sentence here."]);
});
