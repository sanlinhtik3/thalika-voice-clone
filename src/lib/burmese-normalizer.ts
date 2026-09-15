import { spellOutBurmeseNumbers } from "./burmese-numbers";
import { toUnicodeBurmese } from "./zawgyi";
import type { BurmeseNormalizationChange, BurmeseNormalizationResult } from "./types";

/**
 * Prepares a Burmese script for the model and reports every change, so the pronunciation preview
 * the user approves is exactly the text that will be spoken:
 *   1. Zawgyi -> Unicode (Zawgyi reads as nonsense to a model trained on Unicode Burmese)
 *   2. full-width digits -> ASCII, NFC, whitespace tidy-up
 *   3. numbers -> spoken Burmese (the model's own normalizer would read them in English)
 *
 * A user-editable pronunciation lexicon used to run between 2 and 3. It was removed: across 70
 * Burmese generations it never changed a single script - its save failed on any blank row with a
 * generic error, and the modal could be closed without saving - and the case it was most needed for,
 * numbers, is now handled here.
 */
export function normalizeBurmeseScript(script: string): BurmeseNormalizationResult {
  const originalScript = script;
  const changes: BurmeseNormalizationChange[] = [];
  // Encoding first: every later step (NFC, number reading) assumes Unicode.
  const unicode = toUnicodeBurmese(script);
  if (unicode.converted) {
    changes.push({ source: "Zawgyi text", spoken: "Unicode Burmese", reason: "Zawgyi encoding converted so the model reads real Burmese" });
  }
  const canonicalDigits = unicode.text.replace(/[０-９]/g, (digit) => String(digit.charCodeAt(0) - 0xff10));
  if (canonicalDigits !== unicode.text) {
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
