import { spellOutBurmeseNumbers } from "./burmese-numbers";
import type { BurmeseNormalizationChange, BurmeseNormalizationResult } from "./types";

/**
 * Prepares a Burmese script for the model and reports every change, so the pronunciation preview
 * the user approves is exactly the text that will be spoken:
 *   1. full-width digits -> ASCII, NFC, whitespace tidy-up
 *   2. numbers -> spoken Burmese (the model's own normalizer would read them in English)
 * The script is expected to be Unicode Burmese; Zawgyi input is not converted.
 *
 * A user-editable pronunciation lexicon used to run between 1 and 2. It was removed: across 70
 * Burmese generations it never changed a single script - its save failed on any blank row with a
 * generic error, and the modal could be closed without saving - and the case it was most needed for,
 * numbers, is now handled here.
 */
export function normalizeBurmeseScript(script: string): BurmeseNormalizationResult {
  const originalScript = script;
  const changes: BurmeseNormalizationChange[] = [];
  const canonicalDigits = script.replace(/[０-９]/g, (digit) => String(digit.charCodeAt(0) - 0xff10));
  if (canonicalDigits !== script) {
    changes.push({ source: "Full-width digits", spoken: "ASCII digits", reason: "Safe numeric canonicalization" });
  }
  let normalizedScript = canonicalDigits
    .normalize("NFC")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/ *([၊။]) */g, "$1 ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  const numbers = spellOutBurmeseNumbers(normalizedScript);
  normalizedScript = numbers.text;
  const seen = new Set<string>();
  for (const replacement of numbers.replacements) {
    if (seen.has(replacement.source)) continue;
    seen.add(replacement.source);
    changes.push({ source: replacement.source, spoken: replacement.spoken, reason: "Number read in Burmese" });
  }

  return { originalScript, normalizedScript, changes };
}
