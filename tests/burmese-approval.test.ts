import assert from "node:assert/strict";
import test from "node:test";
import { burmeseApprovalSatisfied, normalizationChangesKey, normalizationNeedsApproval } from "../src/lib/burmese-approval";
import { normalizeBurmeseScript } from "../src/lib/burmese-normalizer";

test("a script spoken exactly as written needs no approval at all", () => {
  const plain = normalizeBurmeseScript("မင်္ဂလာပါ ခင်ဗျာ။ ဒီနေ့ စိတ်ဓာတ် အကြောင်း ပြောပါမယ်။");
  assert.equal(normalizationNeedsApproval(plain), false);
  assert.equal(burmeseApprovalSatisfied(plain, {}), true, "no click, no fields");
});

test("when text changes, the approval must cover exactly what will be spoken", () => {
  const withNumbers = normalizeBurmeseScript("၂၀၂၄ ခုနှစ်မှာ 25% တက်ခဲ့တယ်။");
  assert.equal(normalizationNeedsApproval(withNumbers), true);
  assert.equal(burmeseApprovalSatisfied(withNumbers, {}), false);
  assert.equal(burmeseApprovalSatisfied(withNumbers, { normalizationApproved: true, approvedNormalizedScript: "stale text" }), false);
  assert.equal(
    burmeseApprovalSatisfied(withNumbers, { normalizationApproved: true, approvedNormalizedScript: withNumbers.normalizedScript }),
    true,
  );
});

test("editing words keeps the approval; changing what gets rewritten asks again", () => {
  const before = normalizeBurmeseScript("၂၀၂၄ ခုနှစ်မှာ တက်ခဲ့တယ်။");
  const wordEdit = normalizeBurmeseScript("၂၀၂၄ ခုနှစ်မှာ အများကြီး တက်ခဲ့တယ်။");
  const numberEdit = normalizeBurmeseScript("၂၀၂၅ ခုနှစ်မှာ တက်ခဲ့တယ်။");
  assert.equal(normalizationChangesKey(wordEdit), normalizationChangesKey(before), "same changes -> approval stands");
  assert.notEqual(normalizationChangesKey(numberEdit), normalizationChangesKey(before), "a new reading must be seen");
});
