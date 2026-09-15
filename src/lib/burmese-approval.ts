import type { BurmeseNormalizationResult } from "./types";

// When does a Burmese script need the user's sign-off before it is spoken?
//
// Only when normalization actually CHANGED something (a number read aloud, Zawgyi converted): then
// the user should see those changes once. A script that is spoken exactly as typed has nothing to
// review, yet it used to demand an "Approve" click on every generation - and every edit, even one
// that left the changes untouched, threw the approval away and demanded another.
//
// Shared by the studio (to decide whether to ask) and the generation service (the authority).

/** Identity of a set of changes: an approval stays valid while this is unchanged. */
export function normalizationChangesKey(result: Pick<BurmeseNormalizationResult, "changes">) {
  return JSON.stringify(result.changes.map((change) => [change.source, change.spoken]));
}

export function normalizationNeedsApproval(result: Pick<BurmeseNormalizationResult, "changes">) {
  return result.changes.length > 0;
}

/** Server-side gate. The approval must cover exactly the text that will be spoken. */
export function burmeseApprovalSatisfied(
  result: Pick<BurmeseNormalizationResult, "changes" | "normalizedScript">,
  input: { normalizationApproved?: boolean; approvedNormalizedScript?: string },
) {
  if (!normalizationNeedsApproval(result)) return true;
  return Boolean(input.normalizationApproved) && input.approvedNormalizedScript === result.normalizedScript;
}
