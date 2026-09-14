// "။" and "၊" always end a sentence/clause. Latin ". ! ?" and ", ; :" only do when whitespace or the
// end of the text follows - otherwise "$3.5", "1,250.75", "3:15" and "example.com" were cut inside
// the token and re-joined with a space ("$3. 5"), which the model then read as two separate words.
const sentenceBoundary = /((?:[^။.!?\n]|[.!?](?!\s|$))+(?:။|[.!?])?|\n+)/gu;
const clauseBoundary = /((?:[^၊,;:\n]|[,;:](?!\s|$))+(?:၊|[,;:])?|\n+)/gu;

const graphemeSegmenter =
  typeof Intl !== "undefined" && "Segmenter" in Intl
    ? new Intl.Segmenter("my", { granularity: "grapheme" })
    : undefined;

export interface SpeechChunk {
  text: string;
  pauseAfterMs: number;
  paragraphIndex: number;
}

export interface AdaptiveSpeechChunkOptions {
  minimumSeconds: number;
  targetSeconds: number;
  softMaximumSeconds: number;
  hardMaximumSeconds: number;
  estimatedSpeechGraphemesPerSecond: number;
}

function graphemes(value: string) {
  if (!graphemeSegmenter) return Array.from(value);
  return Array.from(graphemeSegmenter.segment(value), (part) => part.segment);
}

export function countSpeechGraphemes(value: string) {
  return graphemes(value).filter((part) => /[\p{L}\p{N}\p{M}]/u.test(part)).length;
}

function takeGraphemes(value: string, maximum: number) {
  return graphemes(value).slice(0, maximum).join("");
}

function splitAtSafeBoundary(segment: string, maxCharacters: number) {
  const result: string[] = [];
  let remaining = segment.trim();

  while (graphemes(remaining).length > maxCharacters) {
    const window = takeGraphemes(remaining, maxCharacters + 1);
    const lastSpace = Math.max(
      window.lastIndexOf(" "),
      window.lastIndexOf("\n"),
      window.lastIndexOf("\t"),
    );
    const minimumUsefulBoundary = Math.floor(window.length * 0.45);
    const splitAt = lastSpace > minimumUsefulBoundary ? lastSpace : takeGraphemes(remaining, maxCharacters).length;
    result.push(remaining.slice(0, splitAt).trim());
    remaining = remaining.slice(splitAt).trim();
  }

  if (remaining) result.push(remaining);
  return result;
}

function splitOversizedSegment(segment: string, maxCharacters: number) {
  if (graphemes(segment).length <= maxCharacters) return [segment.trim()];

  const clauses = Array.from(segment.matchAll(clauseBoundary))
    .map((match) => match[0].trim())
    .filter(Boolean);

  if (clauses.length <= 1) return splitAtSafeBoundary(segment, maxCharacters);

  const chunks: string[] = [];
  let current = "";
  for (const clause of clauses) {
    if (graphemes(clause).length > maxCharacters) {
      if (current) chunks.push(current);
      chunks.push(...splitAtSafeBoundary(clause, maxCharacters));
      current = "";
      continue;
    }

    const candidate = current ? `${current} ${clause}` : clause;
    if (graphemes(candidate).length <= maxCharacters) {
      current = candidate;
    } else {
      if (current) chunks.push(current);
      current = clause;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

function pauseAfter(text: string, endsParagraph: boolean, paragraphIndex: number, paragraphCount: number) {
  if (endsParagraph && paragraphIndex < paragraphCount - 1) return 420;
  if (/[။.!?]$/u.test(text)) return 260;
  if (/[၊,;:]$/u.test(text)) return 160;
  return 120;
}

function sentenceSegments(paragraph: string, hardMaximumGraphemes: number) {
  return Array.from(paragraph.matchAll(sentenceBoundary))
    .map((match) => match[0].trim())
    .filter(Boolean)
    .flatMap((segment) => splitOversizedSegment(segment, hardMaximumGraphemes));
}

function normalizedAdaptiveOptions(options: AdaptiveSpeechChunkOptions) {
  const speechRate = Math.max(0.1, options.estimatedSpeechGraphemesPerSecond);
  const minimumSeconds = Math.max(1, options.minimumSeconds);
  const targetSeconds = Math.max(minimumSeconds, options.targetSeconds);
  const softMaximumSeconds = Math.max(targetSeconds, options.softMaximumSeconds);
  const hardMaximumSeconds = Math.max(softMaximumSeconds, options.hardMaximumSeconds);
  return {
    speechRate,
    minimumGraphemes: Math.max(1, Math.round(minimumSeconds * speechRate)),
    targetGraphemes: Math.max(1, Math.round(targetSeconds * speechRate)),
    softMaximumGraphemes: Math.max(1, Math.round(softMaximumSeconds * speechRate)),
    hardMaximumGraphemes: Math.max(1, Math.round(hardMaximumSeconds * speechRate)),
  };
}

function adaptiveChunkCost(
  graphemeCount: number,
  limits: ReturnType<typeof normalizedAdaptiveOptions>,
) {
  const targetDeviation =
    Math.abs(graphemeCount - limits.targetGraphemes) / limits.targetGraphemes;
  let cost = targetDeviation * targetDeviation + 0.1;
  if (graphemeCount < limits.minimumGraphemes) {
    cost +=
      3 +
      ((limits.minimumGraphemes - graphemeCount) / limits.minimumGraphemes) * 3;
  }
  if (graphemeCount > limits.softMaximumGraphemes) {
    const overflowRange = Math.max(
      1,
      limits.hardMaximumGraphemes - limits.softMaximumGraphemes,
    );
    cost +=
      2 +
      ((graphemeCount - limits.softMaximumGraphemes) / overflowRange) * 2;
  }
  return cost;
}

function groupAdaptiveSegments(
  segments: string[],
  limits: ReturnType<typeof normalizedAdaptiveOptions>,
) {
  const cumulativeGraphemes = [0];
  for (const segment of segments) {
    cumulativeGraphemes.push(
      cumulativeGraphemes[cumulativeGraphemes.length - 1] +
        countSpeechGraphemes(segment),
    );
  }
  const bestCosts = Array.from({ length: segments.length + 1 }, () => Infinity);
  const nextIndexes = Array.from({ length: segments.length }, () => -1);
  bestCosts[segments.length] = 0;

  for (let start = segments.length - 1; start >= 0; start -= 1) {
    for (let end = start; end < segments.length; end += 1) {
      const graphemeCount =
        cumulativeGraphemes[end + 1] - cumulativeGraphemes[start];
      if (graphemeCount > limits.hardMaximumGraphemes) break;

      const cost = adaptiveChunkCost(graphemeCount, limits) + bestCosts[end + 1];
      if (cost < bestCosts[start]) {
        bestCosts[start] = cost;
        nextIndexes[start] = end + 1;
      }
    }
  }

  const groups: string[] = [];
  for (let index = 0; index < segments.length; ) {
    const nextIndex = nextIndexes[index];
    if (nextIndex <= index) {
      // sentenceSegments() already hard-splits oversized input, so this is defensive only.
      groups.push(segments[index]);
      index += 1;
      continue;
    }
    groups.push(segments.slice(index, nextIndex).join(" "));
    index = nextIndex;
  }
  return groups;
}

/**
 * Groups complete sentences near a spoken-duration target. Paragraphs remain separate so their
 * authored pause survives merging; only a sentence longer than the hard ceiling is split by clause
 * or grapheme boundary.
 */
export function splitScriptForAdaptiveSpeech(
  script: string,
  options: AdaptiveSpeechChunkOptions,
): SpeechChunk[] {
  const normalized = script.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return [];

  const limits = normalizedAdaptiveOptions(options);
  const paragraphs = normalized.split(/\n\s*\n+/u).map((paragraph) => paragraph.trim()).filter(Boolean);
  const chunks: SpeechChunk[] = [];

  for (const [paragraphIndex, paragraph] of paragraphs.entries()) {
    const segments = sentenceSegments(paragraph, limits.hardMaximumGraphemes);
    const groups = groupAdaptiveSegments(segments, limits);
    for (const [groupIndex, group] of groups.entries()) {
      const endsParagraph = groupIndex === groups.length - 1;
      chunks.push({
        text: group,
        pauseAfterMs: pauseAfter(group, endsParagraph, paragraphIndex, paragraphs.length),
        paragraphIndex,
      });
    }
  }

  return chunks;
}

export function splitScriptForSpeech(script: string, maxCharacters: number): SpeechChunk[] {
  const normalized = script.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return [];

  const paragraphs = normalized.split(/\n\s*\n+/u).map((paragraph) => paragraph.trim()).filter(Boolean);
  const chunks: SpeechChunk[] = [];

  for (const [paragraphIndex, paragraph] of paragraphs.entries()) {
    const segments = sentenceSegments(paragraph, maxCharacters);
    let current = "";

    for (const segment of segments) {
      const candidate = current ? `${current} ${segment}` : segment;
      if (graphemes(candidate).length <= maxCharacters) {
        current = candidate;
        continue;
      }

      if (current) {
        chunks.push({
          text: current,
          pauseAfterMs: pauseAfter(current, false, paragraphIndex, paragraphs.length),
          paragraphIndex,
        });
      }
      current = segment;
    }

    if (current) {
      chunks.push({
        text: current,
        pauseAfterMs: pauseAfter(current, true, paragraphIndex, paragraphs.length),
        paragraphIndex,
      });
    }
  }

  return chunks;
}

export function splitScriptIntoChunks(script: string, maxCharacters: number) {
  return splitScriptForSpeech(script, maxCharacters).map((chunk) => chunk.text);
}
