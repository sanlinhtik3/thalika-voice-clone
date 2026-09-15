import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { idStamp, localIsoString, ensureDataDirs, dataDir, npcVoicesDir, outputsDir, safeJoin } from "../file-utils";
import { BUILTIN_NPC_CHARACTERS, type NpcCharacter } from "../game-npc";
import { detectAudioFileFormat, excerptPcm24Speech } from "../audio-utils";
import type { ReferenceAudioPayload } from "../types";
import { getJob } from "./job-store";

const npcCharactersFile = path.join(dataDir, "memory", "npc-characters.json");

// An NPC's identity anchor is a reference clip for every later line. It used to be a straight copy
// of the first line's whole master: however long that line ran, it became the reference - injected
// server-side AFTER request validation, so the 50 s / 10 MB reference limits never applied - and the
// model had to encode all of it again for every later line. It is now the line's opening stretch,
// capped here and cut in a natural pause.
const NPC_ANCHOR_MAX_SECONDS = 20;

interface NpcVoiceAnchorRecord {
  characterId: string;
  referenceAudioFile: string;
  /** The whole first line's transcript, for provenance; the clip may cover only its opening. */
  referenceText: string;
  referenceSeconds?: number;
  sourceJobId: string;
  voicePromptHash: string;
  createdAt: string;
}

function assertNpcCharacterId(id: string) {
  if (!/^npc_[a-zA-Z0-9_-]+$/.test(id)) throw new Error("Invalid NPC character id.");
}

function anchorMetadataPath(id: string) {
  assertNpcCharacterId(id);
  return safeJoin(npcVoicesDir, `${id}.json`);
}

function voicePromptHash(voicePrompt: string) {
  return createHash("sha256").update(voicePrompt.trim()).digest("hex").slice(0, 16);
}

async function readCustomCharacters(): Promise<NpcCharacter[]> {
  await ensureDataDirs();
  try {
    const parsed = JSON.parse(await fs.readFile(npcCharactersFile, "utf8"));
    return Array.isArray(parsed) ? parsed.filter((item) => item && typeof item.id === "string") : [];
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
}

async function writeCustomCharacters(characters: NpcCharacter[]) {
  const stored = characters.map(({ voiceAnchor: _voiceAnchor, ...character }) => character);
  await fs.writeFile(npcCharactersFile, `${JSON.stringify(stored, null, 2)}\n`, "utf8");
}

async function baseNpcCharacters() {
  return [...BUILTIN_NPC_CHARACTERS, ...(await readCustomCharacters())];
}

async function readNpcVoiceAnchorRecord(id: string) {
  await ensureDataDirs();
  try {
    return JSON.parse(await fs.readFile(anchorMetadataPath(id), "utf8")) as NpcVoiceAnchorRecord;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
}

async function anchorAudioExists(anchor: NpcVoiceAnchorRecord) {
  try {
    await fs.access(safeJoin(npcVoicesDir, anchor.referenceAudioFile));
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
    throw error;
  }
}

export async function listNpcCharacters() {
  const characters = await baseNpcCharacters();
  return Promise.all(characters.map(async (character) => {
    const anchor = await readNpcVoiceAnchorRecord(character.id);
    const current = anchor?.voicePromptHash === voicePromptHash(character.voicePrompt)
      && await anchorAudioExists(anchor);
    return {
      ...character,
      voiceAnchor: current && anchor
        ? { createdAt: anchor.createdAt, sourceJobId: anchor.sourceJobId }
        : undefined,
    };
  }));
}

export async function createNpcCharacter(input: Omit<NpcCharacter, "id" | "builtin" | "voiceAnchor" | "createdAt" | "updatedAt">) {
  const characters = await readCustomCharacters();
  const timestamp = localIsoString();
  const character: NpcCharacter = {
    ...input,
    id: `npc_custom_${idStamp()}`,
    builtin: false,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  characters.unshift(character);
  await writeCustomCharacters(characters);
  return character;
}

export async function deleteNpcCharacter(id: string) {
  if (!/^npc_custom_[a-zA-Z0-9_-]+$/.test(id)) throw new Error("Only custom NPC characters can be deleted.");
  const characters = await readCustomCharacters();
  const next = characters.filter((character) => character.id !== id);
  if (next.length === characters.length) return false;
  await writeCustomCharacters(next);
  await deleteNpcVoiceAnchor(id);
  return true;
}

export async function getNpcVoiceAnchor(id: string): Promise<{
  referenceAudio: ReferenceAudioPayload;
  referenceText: string;
} | undefined> {
  const character = (await baseNpcCharacters()).find((item) => item.id === id);
  if (!character) return undefined;
  const anchor = await readNpcVoiceAnchorRecord(id);
  if (!anchor || anchor.voicePromptHash !== voicePromptHash(character.voicePrompt)) return undefined;
  if (!await anchorAudioExists(anchor)) return undefined;
  const audio = await fs.readFile(safeJoin(npcVoicesDir, anchor.referenceAudioFile));
  // Anchors are our own 48 kHz mono 24-bit PCM, so the duration is a function of the data size.
  // Reported like an upload's; the length itself is guaranteed when the anchor is written (the
  // anchor is injected after request validation, so no validator ever sees it).
  const durationSeconds = anchor.referenceSeconds ?? Math.max(0, audio.length - 44) / (48_000 * 3);
  return {
    referenceAudio: {
      dataUrl: `data:audio/wav;base64,${audio.toString("base64")}`,
      filename: anchor.referenceAudioFile,
      mimeType: "audio/wav",
      size: audio.length,
      durationSeconds,
    },
    referenceText: anchor.referenceText,
  };
}

export async function saveNpcVoiceAnchor(input: {
  characterId: string;
  sourceJobId: string;
  referenceText: string;
}) {
  assertNpcCharacterId(input.characterId);
  const character = (await baseNpcCharacters()).find((item) => item.id === input.characterId);
  if (!character) throw new Error("NPC character not found.");

  const existing = await readNpcVoiceAnchorRecord(input.characterId);
  if (
    existing
    && existing.voicePromptHash === voicePromptHash(character.voicePrompt)
    && await anchorAudioExists(existing)
  ) {
    return { createdAt: existing.createdAt, sourceJobId: existing.sourceJobId, created: false };
  }

  const job = await getJob(input.sourceJobId);
  if (!job || job.status !== "completed" || !job.audioFile) throw new Error("Completed NPC audio is required to lock this character voice.");
  if (job.productionMode !== "game_npc" || job.npcCharacterId !== input.characterId) {
    throw new Error("The selected audio does not belong to this NPC character.");
  }
  if (!input.referenceText.trim()) throw new Error("NPC anchor transcript is required.");

  await ensureDataDirs();
  const referenceAudioFile = `${input.characterId}.wav`;
  const sourceAudioPath = safeJoin(outputsDir, job.audioFile);
  if (await detectAudioFileFormat(sourceAudioPath) !== "wav") {
    throw new Error("NPC identity anchors require a real PCM WAV output.");
  }
  const excerpt = excerptPcm24Speech(await fs.readFile(sourceAudioPath), { maxSeconds: NPC_ANCHOR_MAX_SECONDS });
  await fs.writeFile(safeJoin(npcVoicesDir, referenceAudioFile), excerpt.wav);
  const record: NpcVoiceAnchorRecord = {
    characterId: input.characterId,
    referenceAudioFile,
    referenceText: input.referenceText.trim(),
    referenceSeconds: Number(excerpt.seconds.toFixed(3)),
    sourceJobId: input.sourceJobId,
    voicePromptHash: voicePromptHash(character.voicePrompt),
    createdAt: localIsoString(),
  };
  await fs.writeFile(anchorMetadataPath(input.characterId), `${JSON.stringify(record, null, 2)}\n`, "utf8");
  return { createdAt: record.createdAt, sourceJobId: record.sourceJobId, created: true };
}

export async function deleteNpcVoiceAnchor(id: string) {
  assertNpcCharacterId(id);
  const record = await readNpcVoiceAnchorRecord(id);
  await fs.unlink(anchorMetadataPath(id)).catch(() => undefined);
  if (record) await fs.unlink(safeJoin(npcVoicesDir, record.referenceAudioFile)).catch(() => undefined);
  return Boolean(record);
}
