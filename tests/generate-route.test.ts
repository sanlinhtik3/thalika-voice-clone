import assert from "node:assert/strict";
import test from "node:test";
import { POST } from "../src/app/api/generate/route";

const burmeseWithNumbers = {
  title: "route test",
  script: "၂၀၂၄ ခုနှစ်မှာ ဈေးနှုန်း 25% တက်ခဲ့တယ်။",
  provider: "voxcpm2",
  format: "wav",
  speed: 1,
  emotion: "neutral",
  voiceDescription: "A calm Burmese narrator.",
};

async function post(body: object) {
  const response = await POST(new Request("http://localhost/api/generate", { method: "POST", body: JSON.stringify(body) }));
  return { status: response.status, body: await response.json() };
}

// Both are refused before any job or script record is written, so this test has no side effects.
test("a missing pronunciation approval is the caller's to fix: 422, not a server error", async () => {
  const { status, body } = await post(burmeseWithNumbers);
  assert.equal(status, 422);
  assert.equal(body.status, "failed");
  assert.match(body.error, /Review and approve the Burmese pronunciation/);
});

test("an approval of text that has since changed says so, also 422", async () => {
  const { status, body } = await post({ ...burmeseWithNumbers, normalizationApproved: true, approvedNormalizedScript: "an older preview" });
  assert.equal(status, 422);
  assert.match(body.error, /changed since it was approved/);
});

test("an unknown voice profile is a 422 with a plain message, not a 500 that leaks a file path", async () => {
  const { status, body } = await post({
    title: "route test",
    script: "Hello there, this is an English test script.",
    provider: "voxcpm2",
    format: "wav",
    speed: 1,
    emotion: "neutral",
    voiceProfileId: "profile_does_not_exist",
  });
  assert.equal(status, 422);
  assert.match(body.error, /no longer exists/);
  assert.ok(!/\/Users\/|ENOENT|data\/profiles/.test(JSON.stringify(body)), "no filesystem detail may reach the client");
});
