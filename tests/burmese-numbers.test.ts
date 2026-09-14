import assert from "node:assert/strict";
import test from "node:test";
import { burmeseCardinal, spellBurmeseNumber, spellOutBurmeseNumbers } from "../src/lib/burmese-numbers";

test("cardinals use the right place words and the creaky tone only before more digits", () => {
  const cases: Array<[number, string]> = [
    [0, "သုည"],
    [7, "ခုနစ်"],
    [10, "တစ်ဆယ်"],
    [20, "နှစ်ဆယ်"],
    [25, "နှစ်ဆယ့်ငါး"],
    [100, "တစ်ရာ"],
    [101, "တစ်ရာ့တစ်"],
    [125, "တစ်ရာ့နှစ်ဆယ့်ငါး"],
    [1500, "တစ်ထောင့်ငါးရာ"],
    [2024, "နှစ်ထောင့်နှစ်ဆယ့်လေး"],
    [80_000, "ရှစ်သောင်း"],
    [250_000, "နှစ်သိန်းငါးသောင်း"],
    [3_500_000, "သုံးသန်းငါးသိန်း"],
    [10_000_000, "တစ်ကုဋေ"],
    [150_000_000, "တစ်ဆယ့်ငါးကုဋေ"],
  ];
  for (const [value, spoken] of cases) assert.equal(burmeseCardinal(value), spoken, String(value));
});

test("Myanmar numerals, grouping, decimals and identifiers", () => {
  assert.equal(spellBurmeseNumber("၂၀၂၄"), "နှစ်ထောင့်နှစ်ဆယ့်လေး");
  assert.equal(spellBurmeseNumber("80,000"), "ရှစ်သောင်း");
  assert.equal(spellBurmeseNumber("3.5"), "သုံး ဒသမ ငါး");
  assert.equal(spellBurmeseNumber("1,250.75"), "တစ်ထောင့်နှစ်ရာ့ငါးဆယ် ဒသမ ခုနစ် ငါး");
  // A leading zero is a phone/account number: digit by digit, never "nine crore...".
  assert.equal(spellBurmeseNumber("09"), "သုည ကိုး");
});

test("numbers in a Burmese sentence become Burmese words, never English", () => {
  const { text } = spellOutBurmeseNumbers("Bitcoin က $80,000 ကို ချီတက်နေတဲ့ ၂၀၂၄ ခုနှစ်မှာ 25% တက်ခဲ့တယ်။");
  assert.equal(text, "Bitcoin က ဒေါ်လာ ရှစ်သောင်း ကို ချီတက်နေတဲ့ နှစ်ထောင့်နှစ်ဆယ့်လေး ခုနှစ်မှာ နှစ်ဆယ့်ငါး ရာခိုင်နှုန်း တက်ခဲ့တယ်။");
  assert.ok(!/[0-9၀-၉]/.test(text), "no digit may survive");
});

test("digits glued to Latin letters are names, left alone for the lexicon", () => {
  const { text, replacements } = spellOutBurmeseNumbers("4G နဲ့ iPhone15 နဲ့ H2O");
  assert.equal(text, "4G နဲ့ iPhone15 နဲ့ H2O");
  assert.equal(replacements.length, 0);
});
