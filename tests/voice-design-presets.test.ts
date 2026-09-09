import assert from "node:assert/strict";
import test from "node:test";
import { BURMESE_VOICE_DESIGN_PRESETS, getVoiceDesignPreset } from "../src/lib/voice-design-presets";

test("Burmese Voice Design catalog provides eight safe ready-to-use presets", () => {
  assert.equal(BURMESE_VOICE_DESIGN_PRESETS.length, 8);
  assert.equal(new Set(BURMESE_VOICE_DESIGN_PRESETS.map((preset) => preset.id)).size, 8);

  for (const preset of BURMESE_VOICE_DESIGN_PRESETS) {
    assert.ok(preset.name.trim());
    assert.ok(preset.description.trim());
    assert.ok(preset.prompt.trim().length >= 300);
    assert.ok(preset.prompt.length <= 1000);
    assert.ok(preset.tone.trim());
    assert.ok(preset.color.trim());
    assert.ok(preset.rhythm.trim());
    assert.ok(preset.speed >= 0.8 && preset.speed <= 1.2);
    assert.ok(preset.inferenceTimesteps >= 4 && preset.inferenceTimesteps <= 30);
    assert.doesNotMatch(preset.prompt, /celebrity|famous|profile|clone/i);
    assert.match(preset.prompt, /Pitch and register:/);
    assert.match(preset.prompt, /Vocal color and resonance:/);
    assert.match(preset.prompt, /Rhythm and phrasing:/);
    assert.match(preset.prompt, /Articulation:/);
    assert.match(preset.prompt, /Keep one stable speaker identity/);
  }

  assert.deepEqual(
    new Set(BURMESE_VOICE_DESIGN_PRESETS.map((preset) => preset.category)),
    new Set(["male", "female", "child_male", "child_female"]),
  );
});

test("Voice Design preset lookup returns only exact preset ids", () => {
  assert.equal(getVoiceDesignPreset("burmese-calm-explainer")?.name, "Calm Explainer");
  assert.equal(getVoiceDesignPreset("unknown"), undefined);
});
