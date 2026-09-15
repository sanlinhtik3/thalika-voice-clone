// Spells numbers out as spoken Burmese before the text reaches the model.
//
// Why this exists: VoxCPM's own text normalizer only knows Chinese and English. Anything without a
// Han character is treated as English, so "$80,000" was read "eighty thousand dollars" and even the
// Myanmar numerals "၂၀၂၄" came out as "two thousand and twenty-four" in the middle of a Burmese
// sentence. Thalika now expands numbers itself (visible in the pronunciation preview) and turns the
// model's normalizer off for Burmese text.

const DIGIT_WORDS = ["သုည", "တစ်", "နှစ်", "သုံး", "လေး", "ငါး", "ခြောက်", "ခုနစ်", "ရှစ်", "ကိုး"];

// Place values under one crore (10^7), highest first. Ten, hundred and thousand take the creaky
// tone (ဆယ့် ရာ့ ထောင့်) when more of the number follows them: 25 နှစ်ဆယ့်ငါး, 1500 တစ်ထောင့်ငါးရာ.
const PLACES: Array<{ value: number; word: string; creaky?: string }> = [
  { value: 1_000_000, word: "သန်း" },
  { value: 100_000, word: "သိန်း" },
  { value: 10_000, word: "သောင်း" },
  { value: 1_000, word: "ထောင်", creaky: "ထောင့်" },
  { value: 100, word: "ရာ", creaky: "ရာ့" },
  { value: 10, word: "ဆယ်", creaky: "ဆယ့်" },
];
const CRORE = 10_000_000;
// Beyond this, digit strings are identifiers (account/phone numbers), not quantities.
const MAX_CARDINAL_DIGITS = 15;

export function toAsciiDigits(value: string) {
  return value.replace(/[၀-၉]/g, (digit) => String(digit.charCodeAt(0) - 0x1040));
}

function belowCrore(value: number) {
  let rest = value;
  let spoken = "";
  for (const place of PLACES) {
    const count = Math.floor(rest / place.value);
    if (count === 0) continue;
    rest -= count * place.value;
    spoken += DIGIT_WORDS[count] + (rest > 0 && place.creaky ? place.creaky : place.word);
  }
  if (rest > 0) spoken += DIGIT_WORDS[rest];
  return spoken;
}

/** 2024 -> နှစ်ထောင့်နှစ်ဆယ့်လေး, 80000 -> ရှစ်သောင်း, 150000000 -> တစ်ဆယ့်ငါးကုဋေ. */
export function burmeseCardinal(value: number): string {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`Unsupported number: ${value}`);
  if (value === 0) return DIGIT_WORDS[0];
  if (value < CRORE) return belowCrore(value);
  const crores = Math.floor(value / CRORE);
  const rest = value % CRORE;
  return `${burmeseCardinal(crores)}ကုဋေ${rest > 0 ? belowCrore(rest) : ""}`;
}

function digitByDigit(digits: string) {
  return Array.from(digits, (digit) => DIGIT_WORDS[Number(digit)]).join(" ");
}

/** Speaks one numeric token ("1,250.75", "၂၀၂၄", "0912345") the way a Burmese reader would. */
export function spellBurmeseNumber(token: string) {
  const ascii = toAsciiDigits(token).replace(/,/g, "");
  const [integerPart, fractionPart] = ascii.split(".");
  // A leading zero or an over-long run is an identifier - a phone or account number - so it is
  // read digit by digit rather than as a (meaningless) quantity.
  const integer =
    (integerPart.length > 1 && integerPart.startsWith("0")) || integerPart.length > MAX_CARDINAL_DIGITS
      ? digitByDigit(integerPart)
      : burmeseCardinal(Number(integerPart));
  return fractionPart ? `${integer} ဒသမ ${digitByDigit(fractionPart)}` : integer;
}

// A number token: optional "$", digits (ASCII or Myanmar) with optional thousands grouping and a
// decimal part, optional "%". It must stand on its own - a digit glued to Latin letters ("4G",
// "H2O", "iPhone15") is part of a name and is left exactly as written.
const NUMBER_TOKEN =
  /(?<![0-9၀-၉A-Za-z])(\$\s?)?([0-9၀-၉]+(?:,[0-9၀-၉]{3})*(?:\.[0-9၀-၉]+)?)(\s?%)?(?![0-9၀-၉A-Za-z]|[.,][0-9၀-၉])/gu;

export interface SpelledNumber {
  source: string;
  spoken: string;
}

export function spellOutBurmeseNumbers(text: string) {
  const replacements: SpelledNumber[] = [];
  const spelled = text.replace(NUMBER_TOKEN, (match: string, dollar: string | undefined, number: string, percent: string | undefined) => {
    let spoken = spellBurmeseNumber(number);
    if (percent) spoken = `${spoken} ရာခိုင်နှုန်း`;
    if (dollar) spoken = `ဒေါ်လာ ${spoken}`;
    replacements.push({ source: match.trim(), spoken });
    return spoken;
  });
  return { text: spelled, replacements };
}
