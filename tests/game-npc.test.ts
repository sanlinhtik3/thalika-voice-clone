import assert from "node:assert/strict";
import test from "node:test";
import { generateRequestSchema } from "../src/lib/validators";
import { BUILTIN_NPC_CHARACTERS, buildNpcActingPrompt, buildNpcStyleControl, createNpcDialogueLine, parseNpcDialogueBatch } from "../src/lib/game-npc";
import { stableVoiceSeed } from "../src/lib/providers/voxcpm2-provider";

test("NPC batch parser maps named lines and preserves fallback dialogue", () => {
  const parsed = parseNpcDialogueBatch(
    "The Guardian: Stay behind me.\nUnknown: Follow the torch.\nA plain line without a name.",
    BUILTIN_NPC_CHARACTERS,
  );
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].characterId, "npc_guardian");
  assert.equal(parsed[0].text, "Stay behind me.");
  assert.equal(parsed[1].characterId, "npc_guardian");
  assert.equal(parsed[2].text, "A plain line without a name.");
});

test("NPC acting controls extend a stable character prompt without changing its identity key", () => {
  const character = BUILTIN_NPC_CHARACTERS[1];
  const line = { ...createNpcDialogueLine(character), text: "Welcome to the market!", emotion: "energetic" as const, pace: 1.1, intensity: "strong" as const };
  const prompt = buildNpcActingPrompt(character, line);
  assert.match(prompt, /strong but controlled character acting/i);
  assert.match(prompt, /brisk pace/i);
  assert.ok(prompt.startsWith(character.voicePrompt));
  const styleOnly = buildNpcStyleControl(line);
  assert.doesNotMatch(styleOnly, /guardian|merchant|spacing/i);
  assert.match(styleOnly, /energetic and engaged/i);
});

test("generation validation accepts Game NPC identity metadata", () => {
  const parsed = generateRequestSchema.parse({
    script: "This is a complete NPC dialogue line.",
    provider: "voxcpm2",
    format: "wav",
    speed: 1,
    emotion: "calm",
    voiceDescription: BUILTIN_NPC_CHARACTERS[0].voicePrompt,
    voiceIdentityKey: BUILTIN_NPC_CHARACTERS[0].id,
    productionMode: "game_npc",
    npcCharacterId: BUILTIN_NPC_CHARACTERS[0].id,
    npcLineId: "line_test_001",
  });
  assert.equal(parsed.productionMode, "game_npc");
  assert.equal(parsed.voiceIdentityKey, "npc_guardian");
});

test("per-line acting prompts retain one deterministic NPC voice seed", () => {
  const base = {
    title: "NPC",
    script: "A complete line of game dialogue.",
    provider: "voxcpm2" as const,
    format: "wav" as const,
    speed: 1,
    emotion: "calm" as const,
    jobId: "job_test",
    scriptId: "script_test",
    voiceIdentityKey: "npc_guardian",
  };
  assert.equal(
    stableVoiceSeed({ ...base, voiceDescription: "Calm guardian acting." }),
    stableVoiceSeed({ ...base, voiceDescription: "Urgent guardian acting." }),
  );
});
