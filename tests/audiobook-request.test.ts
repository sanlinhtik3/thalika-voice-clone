import assert from "node:assert/strict";
import test from "node:test";
import { generateRequestSchema } from "../src/lib/validators";

const validRequest = {
  title: "Production audiobook",
  script: "This is a complete chapter-ready narration script.",
  provider: "voxcpm2",
  format: "wav",
  speed: 1,
  emotion: "calm",
  voiceDescription: "A warm, steady narrator",
};

test("generation validation accepts audiobook production controls", () => {
  const parsed = generateRequestSchema.parse({
    ...validRequest,
    productionMode: "audiobook",
    narrateChapterTitles: false,
  });

  assert.equal(parsed.productionMode, "audiobook");
  assert.equal(parsed.narrateChapterTitles, false);
});

test("generation validation rejects unknown production modes", () => {
  const result = generateRequestSchema.safeParse({
    ...validRequest,
    productionMode: "podcast",
  });

  assert.equal(result.success, false);
});
