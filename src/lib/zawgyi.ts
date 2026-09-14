import { ZawgyiConverter, ZawgyiDetector } from "myanmar-tools";

// Many Myanmar keyboards still produce Zawgyi: legacy font-hack text that reuses the Myanmar code
// block with different meanings and a different storage order (vowel ေ before its consonant,
// kinzi as ၤ, medial ya as ၽ). It looks right in a Zawgyi font but is nonsense to a model trained
// on Unicode Burmese, and it used to pass through detection and normalization untouched.
//
// Google's own detector/converter, gated on high confidence: converting text that is ALREADY
// Unicode corrupts it ("မင်္ဂလာပါ" -> "မင်ျဂလာပါ"), so a doubtful string is left alone.
const ZAWGYI_THRESHOLD = 0.95;

const detector = new ZawgyiDetector();
const converter = new ZawgyiConverter();

export function zawgyiProbability(text: string) {
  return detector.getZawgyiProbability(text);
}

/**
 * Converts Zawgyi to Unicode line by line - a pasted document can mix both encodings - and reports
 * whether anything was converted so the pronunciation preview can say so.
 */
export function toUnicodeBurmese(text: string) {
  let converted = false;
  const lines = text.split("\n").map((line) => {
    if (!line.trim() || detector.getZawgyiProbability(line) < ZAWGYI_THRESHOLD) return line;
    converted = true;
    return converter.zawgyiToUnicode(line);
  });
  return { text: converted ? lines.join("\n") : text, converted };
}
