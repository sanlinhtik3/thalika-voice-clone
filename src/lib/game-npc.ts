import type { VoiceEmotion } from "./types";

export type NpcActingIntensity = "subtle" | "natural" | "strong";

export interface NpcCharacter {
  id: string;
  name: string;
  description: string;
  voicePrompt: string;
  defaultEmotion: VoiceEmotion;
  defaultPace: number;
  inferenceTimesteps: number;
  builtin: boolean;
  voiceAnchor?: {
    createdAt: string;
    sourceJobId: string;
  };
  createdAt?: string;
  updatedAt?: string;
}

export interface NpcDialogueLine {
  id: string;
  characterId: string;
  text: string;
  emotion: VoiceEmotion;
  pace: number;
  intensity: NpcActingIntensity;
}

export const BUILTIN_NPC_CHARACTERS: readonly NpcCharacter[] = [
  {
    id: "npc_guardian",
    name: "The Guardian",
    description: "Grounded protector with calm authority.",
    voicePrompt: "A Burmese man in his early forties with a grounded protector presence. Medium-low baritone, warm dark timbre, firm chest resonance, deliberate Burmese diction, steady rhythm, restrained emotion, and calm authority. Keep one stable adult male identity without age, gender, pitch, or accent drift.",
    defaultEmotion: "calm",
    defaultPace: 0.9,
    inferenceTimesteps: 24,
    builtin: true,
  },
  {
    id: "npc_merchant",
    name: "The Merchant",
    description: "Warm, quick-witted and socially expressive.",
    voicePrompt: "A Burmese woman in her early thirties with a warm, quick-witted merchant personality. Medium mezzo pitch, bright amber timbre, clear forward resonance, crisp Burmese pronunciation, lively conversational rhythm, playful confidence, and controlled energy. Keep one stable adult female identity without age, gender, pitch, or accent drift.",
    defaultEmotion: "energetic",
    defaultPace: 1.1,
    inferenceTimesteps: 20,
    builtin: true,
  },
  {
    id: "npc_guide",
    name: "The Guide",
    description: "Clear companion for quests and tutorials.",
    voicePrompt: "A Burmese man in his late twenties with a clear reassuring adventure-guide presence. Centered tenor register, clean warm timbre, balanced resonance, precise Burmese articulation, natural medium pace, patient phrasing, and gentle emphasis on important directions. Keep one stable adult male identity without age, gender, pitch, or accent drift.",
    defaultEmotion: "calm",
    defaultPace: 1,
    inferenceTimesteps: 20,
    builtin: true,
  },
  {
    id: "npc_rival",
    name: "The Rival",
    description: "Sharp presence with restrained intensity.",
    voicePrompt: "A Burmese woman in her late twenties with a sharp, focused rival presence. Low-mezzo register, cool compact timbre, controlled resonance, confident Burmese articulation, measured rhythm, restrained dramatic tension, and precise sentence endings. Keep one stable adult female identity without age, gender, pitch, or accent drift.",
    defaultEmotion: "dramatic",
    defaultPace: 1,
    inferenceTimesteps: 24,
    builtin: true,
  },
] as const;

export function buildNpcActingPrompt(character: NpcCharacter, line: NpcDialogueLine) {
  return `${character.voicePrompt} ${buildNpcStyleControl(line)}`;
}

export function buildNpcStyleControl(line: NpcDialogueLine) {
  const emotion = {
    neutral: "neutral and composed",
    calm: "calm and reassuring",
    energetic: "energetic and engaged without shouting",
    dramatic: "dramatic with controlled tension",
  }[line.emotion];
  const intensity = {
    subtle: "subtle realistic acting",
    natural: "natural conversational acting",
    strong: "strong but controlled character acting with clear words",
  }[line.intensity];
  const pace = line.pace < 0.95 ? "unhurried pace" : line.pace > 1.05 ? "brisk pace without rushing" : "steady medium pace";
  return `${emotion}, ${intensity}, ${pace}`;
}

export function createNpcDialogueLine(character: NpcCharacter, index = 0): NpcDialogueLine {
  return {
    id: `line_${Date.now().toString(36)}_${index}_${Math.random().toString(36).slice(2, 6)}`,
    characterId: character.id,
    text: "",
    emotion: character.defaultEmotion,
    pace: character.defaultPace,
    intensity: "natural",
  };
}

export function parseNpcDialogueBatch(input: string, characters: readonly NpcCharacter[]) {
  const lookup = new Map(characters.map((character) => [character.name.toLocaleLowerCase(), character]));
  const fallback = characters[0];
  if (!fallback) return [];

  return input
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((value) => value.trim())
    .filter(Boolean)
    .map((value, index) => {
      const match = value.match(/^([^:]{1,80}):\s*(.+)$/u);
      const character = match ? lookup.get(match[1].trim().toLocaleLowerCase()) || fallback : fallback;
      const line = createNpcDialogueLine(character, index);
      return { ...line, text: match ? match[2].trim() : value };
    });
}
