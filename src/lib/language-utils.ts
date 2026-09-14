import type { LanguageCode, LanguageDetectionResult } from "./types";

// Script-based, not language-based: VoxCPM2 takes no language tag ("input text in any supported
// language directly"), so all Thalika needs to know is (a) whether the text is Burmese, which turns
// on the Burmese QA layer, and (b) whether it is written in a script the model was trained on.
//
// The previous detector knew five scripts by raw code-point count. Russian - listed as supported -
// was blocked for having no Cyrillic rule; so were Thai, Hindi, Arabic and the rest of the model's
// 30 languages. And a Burmese sentence naming a few brands ("Google, Apple, Meta ... ရှယ်ယာ") was
// out-counted by Latin letters and classified English, silently skipping the Burmese QA and the
// pronunciation lexicon exactly where brand names needed it.
const languageLabels: Record<LanguageCode, string> = {
  unknown: "Unknown",
  my: "Burmese / Myanmar",
  en: "English or another Latin-script language",
  zh: "Chinese",
  ja: "Japanese",
  ko: "Korean",
  yue: "Cantonese",
  de: "German",
  fr: "French",
  ru: "Russian",
  pt: "Portuguese",
  es: "Spanish",
  it: "Italian",
  ar: "Arabic",
  el: "Greek",
  he: "Hebrew",
  hi: "Hindi",
  th: "Thai",
  lo: "Lao",
  km: "Khmer",
  mixed_supported: "Mixed supported languages"
};

// Every script used by a VoxCPM2 language (model card: 30 languages).
const SCRIPTS: Array<{ code: LanguageCode; pattern: RegExp; reason: string }> = [
  { code: "my", pattern: /\p{Script=Myanmar}/gu, reason: "Myanmar script was detected." },
  { code: "ja", pattern: /[\p{Script=Hiragana}\p{Script=Katakana}]/gu, reason: "Japanese kana were detected." },
  { code: "ko", pattern: /\p{Script=Hangul}/gu, reason: "Korean Hangul was detected." },
  { code: "zh", pattern: /\p{Script=Han}/gu, reason: "CJK ideographs were detected." },
  { code: "en", pattern: /\p{Script=Latin}/gu, reason: "Latin script was detected." },
  { code: "ru", pattern: /\p{Script=Cyrillic}/gu, reason: "Cyrillic script was detected." },
  { code: "el", pattern: /\p{Script=Greek}/gu, reason: "Greek script was detected." },
  { code: "he", pattern: /\p{Script=Hebrew}/gu, reason: "Hebrew script was detected." },
  { code: "ar", pattern: /\p{Script=Arabic}/gu, reason: "Arabic script was detected." },
  { code: "hi", pattern: /\p{Script=Devanagari}/gu, reason: "Devanagari script was detected." },
  { code: "th", pattern: /\p{Script=Thai}/gu, reason: "Thai script was detected." },
  { code: "lo", pattern: /\p{Script=Lao}/gu, reason: "Lao script was detected." },
  { code: "km", pattern: /\p{Script=Khmer}/gu, reason: "Khmer script was detected." },
];

// Burmese grammar (ကို မှာ တယ် နဲ့ ...) keeps well above this share even in a sentence full of
// English brand names, while an English text quoting one Burmese word stays far below it.
const BURMESE_MINIMUM_SHARE = 0.15;
// Kanji-heavy Japanese can contain more Han than kana; any real share of kana means Japanese.
const KANA_MINIMUM_SHARE = 0.05;
// Below this share of model-supported letters the text is mostly an unsupported script.
const SUPPORTED_MINIMUM_SHARE = 0.5;

function result(code: LanguageCode, confidence: number, reason: string): LanguageDetectionResult {
  return { code, label: languageLabels[code], confidence, reason };
}

export function detectScriptLanguage(script: string): LanguageDetectionResult {
  const text = script.trim();
  if (!text) return result("unknown", 0, "No script text was provided.");

  const counts = SCRIPTS.map((entry) => ({ ...entry, count: Array.from(text.matchAll(entry.pattern)).length }));
  const supported = counts.reduce((sum, entry) => sum + entry.count, 0);
  if (supported === 0) {
    return result("unknown", 0.2, "No writing system supported by VoxCPM2 was detected.");
  }
  const letters = Math.max(supported, Array.from(text.matchAll(/[\p{L}\p{M}]/gu)).length);
  if (supported / letters < SUPPORTED_MINIMUM_SHARE) {
    return result("unknown", 0.3, "Most of this text is in a writing system VoxCPM2 does not support.");
  }

  const share = (code: LanguageCode) => (counts.find((entry) => entry.code === code)?.count || 0) / supported;
  const burmese = share("my");
  if (burmese >= BURMESE_MINIMUM_SHARE) {
    return result("my", Math.min(0.99, Math.max(0.5, burmese)), "Myanmar script was detected.");
  }
  if (share("ja") >= KANA_MINIMUM_SHARE) {
    return result("ja", Math.min(0.99, share("ja") + share("zh")), "Japanese kana were detected.");
  }

  const ranked = [...counts].sort((left, right) => right.count - left.count);
  const [top, second] = ranked;
  const cjkAndLatin = new Set<LanguageCode>(["en", "zh", "ja", "ko"]);
  if (second && second.count > 0 && cjkAndLatin.has(top.code) && cjkAndLatin.has(second.code)) {
    return result("mixed_supported", Math.min(0.99, top.count / supported), "Multiple supported writing systems were detected.");
  }
  return result(top.code, Math.min(0.99, Math.max(0.4, top.count / supported)), top.reason);
}

// VoxCPM's normalizer is Chinese-or-English only: text without a Han character goes through the
// English normalizer, which spells every number in English - including Myanmar numerals, since
// Python's isdigit() accepts them. It is only safe when every letter is Latin or Han. Burmese
// numbers are spelled out by Thalika's own Burmese normalizer instead.
export function modelTextNormalizerApplies(text: string) {
  for (const match of text.matchAll(/\p{L}/gu)) {
    if (!/\p{Script=Latin}|\p{Script=Han}/u.test(match[0])) return false;
  }
  return true;
}
