import assert from "node:assert/strict";
import test from "node:test";
import { normalizeBurmeseScript } from "../src/lib/burmese-normalizer";
import { detectScriptLanguage } from "../src/lib/language-utils";
import { preflightProvider } from "../src/lib/provider-capabilities";
import { toUnicodeBurmese } from "../src/lib/zawgyi";

const UNICODE = "မင်္ဂလာပါ ကျွန်တော် ကြိုးစားနေပါတယ်။";
const ZAWGYI = "မဂၤလာပါ ကၽြန္ေတာ္ ႀကိဳးစားေနပါတယ္။";

test("Zawgyi is converted to the exact Unicode text; Unicode is never touched", () => {
  assert.deepEqual(toUnicodeBurmese(ZAWGYI), { text: UNICODE, converted: true });
  // Running the converter over Unicode corrupts it, so the confidence gate must keep it away.
  assert.deepEqual(toUnicodeBurmese(UNICODE), { text: UNICODE, converted: false });
  assert.deepEqual(toUnicodeBurmese("Hello 123"), { text: "Hello 123", converted: false });
});

test("a mixed document is converted line by line", () => {
  const { text } = toUnicodeBurmese(`${UNICODE}\n${ZAWGYI}`);
  assert.equal(text, `${UNICODE}\n${UNICODE}`);
});

test("the Burmese normalizer converts Zawgyi before anything else and says so", () => {
  // Zawgyi first, so the later steps (number reading) see real Unicode Burmese.
  const result = normalizeBurmeseScript(`${ZAWGYI} ၂၀၂၄`);
  assert.equal(result.normalizedScript, `${UNICODE} နှစ်ထောင့်နှစ်ဆယ့်လေး`);
  assert.ok(result.changes.some((change) => change.source === "Zawgyi text"));
  assert.ok(result.changes.some((change) => change.source === "၂၀၂၄" && change.spoken === "နှစ်ထောင့်နှစ်ဆယ့်လေး"));
});

test("Burmese stays Burmese even when brand names out-count its letters", () => {
  assert.equal(detectScriptLanguage("Google, Apple, Meta, Microsoft, Amazon နဲ့ Nvidia ရှယ်ယာ").code, "my");
  assert.equal(detectScriptLanguage("အခု Crypto ဈေးကျနေလို့ Google, Apple, Meta Facebook, Microsoft တို့လို Stock တွေ ဝယ်တယ်။").code, "my");
  // ...while an English sentence quoting a single Burmese word remains English.
  assert.equal(detectScriptLanguage("The Burmese greeting is written as ပါ in a long English explanation of politeness.").code, "en");
});

test("every script on the VoxCPM2 model card is accepted", () => {
  const samples: Record<string, string> = {
    ru: "Привет, как у тебя дела сегодня?",
    th: "สวัสดีครับ วันนี้อากาศดีมาก",
    hi: "नमस्ते, आज मौसम बहुत अच्छा है।",
    ar: "مرحبا، كيف حالك اليوم؟",
    el: "Καλημέρα, τι κάνεις σήμερα;",
    he: "שלום, מה שלומך היום?",
    km: "សួស្តី តើអ្នកសុខសប្បាយទេ",
    lo: "ສະບາຍດີ ມື້ນີ້ອາກາດດີຫຼາຍ",
  };
  for (const [code, script] of Object.entries(samples)) {
    assert.equal(detectScriptLanguage(script).code, code, code);
    const preflight = preflightProvider({ provider: "voxcpm2", script, voiceDescription: "calm narrator" } as never);
    assert.ok(preflight.ok, `${code} must not be blocked: ${preflight.message}`);
  }
});

test("kanji-heavy Japanese is Japanese, not Chinese; unsupported scripts are blocked", () => {
  assert.equal(detectScriptLanguage("東京都庁の職員が新しい制度を発表した。").code, "ja");
  assert.equal(detectScriptLanguage("中华人民共和国成立于一九四九年。").code, "zh");
  const georgian = preflightProvider({ provider: "voxcpm2", script: "გამარჯობა, როგორ ხარ დღეს?", voiceDescription: "calm" } as never);
  assert.equal(georgian.ok, false);
});
