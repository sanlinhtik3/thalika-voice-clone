import assert from "node:assert/strict";
import test from "node:test";
import {
  AUDIOBOOK_CHAPTER_PAUSE_MILLISECONDS,
  buildAudiobookChapterMarkers,
  buildAudiobookManifest,
  buildAudiobookPlan,
  splitAudiobookForSpeech,
} from "../src/lib/audiobook";

const policy = {
  minimumSeconds: 4,
  targetSeconds: 6,
  softMaximumSeconds: 8,
  hardMaximumSeconds: 10,
  estimatedSpeechGraphemesPerSecond: 1,
};

test("audiobook plan turns Markdown headings into ordered chapters", () => {
  const plan = buildAudiobookPlan(
    "# Opening\nFirst chapter text.\n\n## Arrival\nSecond chapter text.",
    { narrateChapterTitles: true },
  );

  assert.deepEqual(
    plan.chapters.map((chapter) => chapter.title),
    ["Opening", "Arrival"],
  );
  assert.match(plan.chapters[0].narrationText, /^Opening။\n\nFirst chapter text\.$/u);
  assert.match(plan.chapters[1].narrationText, /^Arrival။\n\nSecond chapter text\.$/u);
});

test("chapter headings remain metadata when title narration is disabled", () => {
  const plan = buildAudiobookPlan("# Opening\nTarget speech only.", {
    narrateChapterTitles: false,
  });

  assert.equal(plan.chapters.length, 1);
  assert.equal(plan.chapters[0].title, "Opening");
  assert.equal(plan.chapters[0].narrationText, "Target speech only.");
});

test("scripts without headings remain one backward-compatible chapter", () => {
  const plan = buildAudiobookPlan("A single continuous narration.", {
    fallbackTitle: "My book",
    narrateChapterTitles: true,
  });

  assert.equal(plan.chapters.length, 1);
  assert.equal(plan.chapters[0].title, "My book");
  assert.equal(plan.chapters[0].explicitHeading, false);
  assert.equal(plan.chapters[0].narrationText, "A single continuous narration.");
});

test("audiobook chunks preserve chapter identity and enforce a chapter pause", () => {
  const plan = buildAudiobookPlan("# One\naaaaa။ bbbbb။\n# Two\nccccc။", {
    narrateChapterTitles: false,
  });
  const chunks = splitAudiobookForSpeech(plan, policy);
  const firstChapter = chunks.filter((chunk) => chunk.chapterIndex === 0);
  const secondChapter = chunks.filter((chunk) => chunk.chapterIndex === 1);

  assert.ok(firstChapter.length > 0);
  assert.ok(secondChapter.length > 0);
  assert.equal(firstChapter.at(-1)?.pauseAfterMs, AUDIOBOOK_CHAPTER_PAUSE_MILLISECONDS);
  assert.equal(secondChapter.at(-1)?.chapterTitle, "Two");
  assert.ok(chunks.every((chunk) => chunk.chapterChunkCount > chunk.chapterChunkIndex));
});

test("chapter markers map mastered chunk durations and inserted pauses onto one timeline", () => {
  const plan = buildAudiobookPlan("# One\naaaaa။\n# Two\nbbbbb။", {
    narrateChapterTitles: false,
  });
  const chunks = splitAudiobookForSpeech(plan, policy);
  assert.equal(chunks.length, 2);

  const markers = buildAudiobookChapterMarkers(chunks, [4.5, 5.25], [1_200]);

  assert.deepEqual(markers, [
    {
      index: 0,
      title: "One",
      startSeconds: 0,
      endSeconds: 4.5,
      durationSeconds: 4.5,
      chunkCount: 1,
    },
    {
      index: 1,
      title: "Two",
      startSeconds: 5.7,
      endSeconds: 10.95,
      durationSeconds: 5.25,
      chunkCount: 1,
    },
  ]);
});

test("audiobook manifest locks the production WAV contract", () => {
  const chapters = [
    {
      index: 0,
      title: "Opening",
      startSeconds: 0,
      endSeconds: 32.25,
      durationSeconds: 32.25,
      chunkCount: 1,
    },
  ];

  assert.deepEqual(
    buildAudiobookManifest({
      title: "  My Book  ",
      masterFile: "voice_master.wav",
      narrateChapterTitles: true,
      chapters,
    }),
    {
      version: 1,
      title: "My Book",
      masterFile: "voice_master.wav",
      format: "wav",
      sampleRate: 48_000,
      channels: 1,
      bitDepth: 24,
      narrateChapterTitles: true,
      chapters,
    },
  );
});
