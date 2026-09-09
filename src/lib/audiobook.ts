import { splitScriptForAdaptiveSpeech, type AdaptiveSpeechChunkOptions, type SpeechChunk } from "./script-chunker";
import type { AudiobookChapterMarker } from "./types";

export const AUDIOBOOK_CHAPTER_PAUSE_MILLISECONDS = 1_200;

function timelineSeconds(value: number) {
  return Math.round(value * 1_000_000) / 1_000_000;
}

export interface AudiobookChapterPlan {
  index: number;
  title: string;
  text: string;
  narrationText: string;
  explicitHeading: boolean;
}

export interface AudiobookPlan {
  chapters: AudiobookChapterPlan[];
  narrateChapterTitles: boolean;
}

export interface AudiobookManifest {
  version: 1;
  title: string;
  masterFile: string;
  format: "wav";
  sampleRate: 48_000;
  channels: 1;
  bitDepth: 24;
  narrateChapterTitles: boolean;
  chapters: AudiobookChapterMarker[];
}

export interface AudiobookSpeechChunk extends SpeechChunk {
  chapterIndex: number;
  chapterTitle: string;
  chapterChunkIndex: number;
  chapterChunkCount: number;
}

interface BuildAudiobookPlanOptions {
  fallbackTitle?: string;
  narrateChapterTitles?: boolean;
}

function chapterNarration(title: string, text: string, narrateTitle: boolean) {
  if (!narrateTitle) return text.trim();
  const spokenTitle = /[။.!?]$/u.test(title) ? title : `${title}။`;
  return text.trim() ? `${spokenTitle}\n\n${text.trim()}` : spokenTitle;
}

/**
 * Parses authored Markdown chapter headings without changing the body text. Headings are metadata
 * unless narrateChapterTitles is enabled; scripts without headings remain one chapter.
 */
export function buildAudiobookPlan(
  script: string,
  options: BuildAudiobookPlanOptions = {},
): AudiobookPlan {
  const normalized = script.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return { chapters: [], narrateChapterTitles: options.narrateChapterTitles ?? true };

  const narrateChapterTitles = options.narrateChapterTitles ?? true;
  const lines = normalized.split("\n");
  const chapters: Array<{ title: string; lines: string[]; explicitHeading: boolean }> = [];
  let current = {
    title: options.fallbackTitle?.trim() || "Chapter 1",
    lines: [] as string[],
    explicitHeading: false,
  };

  const flush = () => {
    const text = current.lines.join("\n").trim();
    if (text || (current.explicitHeading && narrateChapterTitles)) {
      chapters.push({ ...current, lines: [text] });
    }
  };

  for (const line of lines) {
    const heading = line.match(/^#{1,2}\s+(.+?)\s*$/u);
    if (!heading) {
      current.lines.push(line);
      continue;
    }

    flush();
    current = {
      title: heading[1].trim(),
      lines: [],
      explicitHeading: true,
    };
  }
  flush();

  const planned = chapters.map((chapter, index) => {
    const text = chapter.lines.join("\n").trim();
    return {
      index,
      title: chapter.title || `Chapter ${index + 1}`,
      text,
      narrationText: chapterNarration(
        chapter.title || `Chapter ${index + 1}`,
        text,
        chapter.explicitHeading && narrateChapterTitles,
      ),
      explicitHeading: chapter.explicitHeading,
    };
  });

  return { chapters: planned, narrateChapterTitles };
}

export function splitAudiobookForSpeech(
  plan: AudiobookPlan,
  options: AdaptiveSpeechChunkOptions,
): AudiobookSpeechChunk[] {
  const chunks: AudiobookSpeechChunk[] = [];

  for (const [chapterPosition, chapter] of plan.chapters.entries()) {
    const chapterChunks = splitScriptForAdaptiveSpeech(chapter.narrationText, options);
    for (const [chapterChunkIndex, chunk] of chapterChunks.entries()) {
      const isChapterEnd = chapterChunkIndex === chapterChunks.length - 1;
      const hasNextChapter = chapterPosition < plan.chapters.length - 1;
      chunks.push({
        ...chunk,
        pauseAfterMs:
          isChapterEnd && hasNextChapter
            ? Math.max(chunk.pauseAfterMs, AUDIOBOOK_CHAPTER_PAUSE_MILLISECONDS)
            : chunk.pauseAfterMs,
        chapterIndex: chapter.index,
        chapterTitle: chapter.title,
        chapterChunkIndex,
        chapterChunkCount: chapterChunks.length,
      });
    }
  }

  return chunks;
}

export function buildAudiobookChapterMarkers(
  chunks: AudiobookSpeechChunk[],
  chunkDurationsSeconds: number[],
  insertedPausesMilliseconds: number[],
): AudiobookChapterMarker[] {
  const markers = new Map<number, AudiobookChapterMarker>();
  let cursorSeconds = 0;

  for (const [index, chunk] of chunks.entries()) {
    const durationSeconds = Math.max(0, chunkDurationsSeconds[index] ?? 0);
    const existing = markers.get(chunk.chapterIndex);
    const marker = existing || {
      index: chunk.chapterIndex,
      title: chunk.chapterTitle,
      startSeconds: cursorSeconds,
      endSeconds: cursorSeconds,
      durationSeconds: 0,
      chunkCount: chunk.chapterChunkCount,
    };

    cursorSeconds = timelineSeconds(cursorSeconds + durationSeconds);
    marker.endSeconds = cursorSeconds;
    marker.durationSeconds = timelineSeconds(marker.endSeconds - marker.startSeconds);
    markers.set(chunk.chapterIndex, marker);
    cursorSeconds = timelineSeconds(
      cursorSeconds + Math.max(0, insertedPausesMilliseconds[index] ?? 0) / 1000,
    );
  }

  return [...markers.values()].sort((left, right) => left.index - right.index);
}

export function buildAudiobookManifest(input: {
  title?: string;
  masterFile: string;
  narrateChapterTitles: boolean;
  chapters: AudiobookChapterMarker[];
}): AudiobookManifest {
  return {
    version: 1,
    title: input.title?.trim() || "Untitled Audiobook",
    masterFile: input.masterFile,
    format: "wav",
    sampleRate: 48_000,
    channels: 1,
    bitDepth: 24,
    narrateChapterTitles: input.narrateChapterTitles,
    chapters: input.chapters,
  };
}
