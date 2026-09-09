import assert from "node:assert/strict";
import test from "node:test";
import { buildVoxCPM2GenerateData } from "../src/lib/providers/voxcpm2-provider";
import type { GenerateVoiceInput } from "../src/lib/types";

const input: GenerateVoiceInput = {
  jobId: "job_test",
  scriptId: "script_test",
  script: "စမ်းသပ် အသံစာသား ဖြစ်ပါသည်။",
  provider: "voxcpm2",
  format: "wav",
  speed: 1,
  emotion: "calm",
  referenceText: "ဤစာသားသည် မူရင်းအသံတွင် ပြောထားသော စာသားဖြစ်သည်။",
  referenceAudio: {
    dataUrl: "data:audio/wav;base64,UklGRg==",
    filename: "reference.wav",
    mimeType: "audio/wav",
    size: 8,
  },
};

// Regression guard. Sending prompt_wav_path/prompt_text makes VoxCPM speak the reference
// transcript before the target text (measured: 2.24s -> 8.96s for the same 28-character target).
// Cloning must stay on reference_wav_path alone, so args 4/5 are pinned to false/"" on every path.
test("cloning never enables prompt-continuation, even with a transcript on hand", () => {
  for (const isLocal of [true, false]) {
    const data = buildVoxCPM2GenerateData(input, "/tmp/reference.wav", input.script, isLocal, 123);

    assert.equal(data[0], input.script);
    assert.equal(data[1], "");
    assert.equal(data[3], false, `use_prompt_text must stay false (isLocal=${isLocal})`);
    assert.equal(data[4], "", `prompt_text must stay empty (isLocal=${isLocal})`);
    assert.ok(!JSON.stringify(data).includes(input.referenceText!), "transcript must never reach the payload");
  }
});

test("local adds the extra controls; public keeps the fixed eight-argument signature", () => {
  const local = buildVoxCPM2GenerateData(input, "/tmp/reference.wav", input.script, true, 123);
  assert.equal(local[8], 24);
  assert.equal(local[9], true);
  assert.equal(local[10], 123);

  const remote = buildVoxCPM2GenerateData(input, "/tmp/reference.wav", input.script, false, 123);
  assert.equal(remote.length, 8);
});

test("voice design keeps only the user-authored description as its control", () => {
  const designInput: GenerateVoiceInput = {
    ...input,
    referenceAudio: undefined,
    referenceText: "",
    voiceDescription: "A warm Burmese narrator",
  };
  const data = buildVoxCPM2GenerateData(designInput, undefined, designInput.script, true, 123);

  assert.equal(data[0], designInput.script);
  assert.equal(data[1], designInput.voiceDescription);
  assert.equal(data[2], null);
  assert.equal(data[3], false);
});

test("Game NPC reference cloning keeps the anchor and sends concise Style Control", () => {
  const npcInput: GenerateVoiceInput = {
    ...input,
    referenceText: "",
    productionMode: "game_npc",
    npcCharacterId: "npc_guardian",
    voiceIdentityKey: "npc_guardian",
    voiceDescription: "calm and reassuring, natural conversational acting, steady medium pace",
    cloneStrength: 2,
  };
  const data = buildVoxCPM2GenerateData(npcInput, "/tmp/npc_guardian.wav", npcInput.script, true, 123);

  assert.equal(data[1], npcInput.voiceDescription);
  assert.notEqual(data[2], null);
  assert.equal(data[3], false);
  assert.equal(data[4], "");
  assert.equal(data[5], 2);
});
