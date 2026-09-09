export type VoiceDesignCategory = "male" | "female" | "child_male" | "child_female";

export interface VoiceDesignPreset {
  id: string;
  name: string;
  category: VoiceDesignCategory;
  categoryLabel: "Male" | "Female" | "Child · Male" | "Child · Female";
  description: string;
  tone: string;
  color: string;
  rhythm: string;
  prompt: string;
  speed: number;
  inferenceTimesteps: number;
}

interface VoicePromptProfile {
  identity: string;
  register: string;
  color: string;
  rhythm: string;
  articulation: string;
  performance: string;
}

function createProductionPrompt(profile: VoicePromptProfile) {
  return [
    `${profile.identity}, speaking natural standard Burmese.`,
    `Pitch and register: ${profile.register}.`,
    `Vocal color and resonance: ${profile.color}.`,
    `Rhythm and phrasing: ${profile.rhythm}.`,
    `Articulation: ${profile.articulation}.`,
    `Performance: ${profile.performance}.`,
    "Keep one stable speaker identity, consistent pitch and timbre, natural breaths, clean sentence endings, and controlled dynamics; no shouting, whispering, singing, character switching, or accent drift."
  ].join(" ");
}

// These are synthetic Burmese voices, not impersonations. Each prompt uses the same production
// contract so identity, timbre and rhythm remain as stable as possible across long-form chunks.
export const BURMESE_VOICE_DESIGN_PRESETS: readonly VoiceDesignPreset[] = [
  {
    id: "burmese-calm-explainer",
    name: "Calm Explainer",
    category: "male",
    categoryLabel: "Male",
    description: "Patient, intelligent delivery for education and technical explanations.",
    tone: "Calm confidence",
    color: "Warm baritone",
    rhythm: "Measured",
    prompt: createProductionPrompt({
      identity: "A Burmese man in his early thirties with a composed, intelligent and approachable presence",
      register: "medium-low baritone, relaxed and steady, never heavy",
      color: "warm, clear and lightly rounded, with balanced chest resonance and no nasal edge",
      rhythm: "measured conversational pace, short idea-level pauses, gentle downward sentence endings",
      articulation: "precise Burmese consonants, open vowels, readable numbers and names, no over-enunciation",
      performance: "patient explanation, calm confidence, subtle emphasis only on key information"
    }),
    speed: 1,
    inferenceTimesteps: 22,
  },
  {
    id: "burmese-trusted-news",
    name: "Trusted News",
    category: "female",
    categoryLabel: "Female",
    description: "Authoritative, neutral delivery for news, reports and current affairs.",
    tone: "Trustworthy",
    color: "Clear mezzo",
    rhythm: "Even newsroom",
    prompt: createProductionPrompt({
      identity: "A Burmese woman in her early thirties with credible newsroom authority and a composed presence",
      register: "centered mezzo register, stable pitch, neither bright nor overly deep",
      color: "clean, focused and polished, with gentle warmth and controlled forward resonance",
      rhythm: "even newsroom cadence, concise pauses at punctuation, firm but natural sentence endings",
      articulation: "crisp standard Burmese diction, accurate names and figures, smooth consonant transitions",
      performance: "objective and trustworthy, restrained emotion, clear hierarchy between headline and detail"
    }),
    speed: 1,
    inferenceTimesteps: 24,
  },
  {
    id: "burmese-warm-storyteller",
    name: "Warm Storyteller",
    category: "female",
    categoryLabel: "Female",
    description: "Emotionally rich, intimate narration for stories and audiobooks.",
    tone: "Warm empathy",
    color: "Velvety mezzo",
    rhythm: "Flowing",
    prompt: createProductionPrompt({
      identity: "A mature Burmese woman with an intimate storyteller presence, gentle confidence and emotional intelligence",
      register: "comfortable low-mezzo range with smooth, controlled pitch movement",
      color: "velvety, warm and full without breathiness, with soft chest resonance",
      rhythm: "unhurried flowing phrases, natural narrative pauses, subtle tempo changes that follow meaning",
      articulation: "clear Burmese words with connected phrasing, soft consonant edges and natural vowel length",
      performance: "emotionally attentive and cinematic but never theatrical, using restrained emphasis and believable warmth"
    }),
    speed: 0.9,
    inferenceTimesteps: 28,
  },
  {
    id: "burmese-premium-brand",
    name: "Premium Brand",
    category: "male",
    categoryLabel: "Male",
    description: "Refined commercial presence for premium brands and campaigns.",
    tone: "Assured elegance",
    color: "Smooth low-mid",
    rhythm: "Controlled",
    prompt: createProductionPrompt({
      identity: "A Burmese man in his late thirties with refined modern confidence and an understated premium presence",
      register: "smooth low-mid register, stable pitch with small intentional inflections",
      color: "rich, clean and satin-like, with controlled chest resonance and no roughness",
      rhythm: "economical medium pace, deliberate phrase grouping, polished pauses before important brand ideas",
      articulation: "clean standard Burmese diction, effortless loanwords, precise endings without sounding formal",
      performance: "assured and aspirational, controlled energy, tasteful emphasis and no sales-pitch exaggeration"
    }),
    speed: 1,
    inferenceTimesteps: 26,
  },
  {
    id: "burmese-friendly-host",
    name: "Friendly Social Host",
    category: "female",
    categoryLabel: "Female",
    description: "Bright, natural conversation for social videos and friendly hosting.",
    tone: "Friendly energy",
    color: "Bright warm",
    rhythm: "Conversational",
    prompt: createProductionPrompt({
      identity: "A Burmese woman in her mid twenties with an open, friendly and naturally engaging host personality",
      register: "medium register with light expressive pitch variation and no squeaky peaks",
      color: "bright, warm and clean, with lively forward resonance and a soft lower body",
      rhythm: "natural conversational pace, responsive micro-pauses, energetic flow without rushing",
      articulation: "clear everyday Burmese, relaxed consonants, natural particles and easy-to-follow phrasing",
      performance: "approachable and upbeat, smiling tone with controlled excitement, never shouting or sounding promotional"
    }),
    speed: 1.1,
    inferenceTimesteps: 24,
  },
  {
    id: "burmese-documentary",
    name: "Documentary Narrator",
    category: "male",
    categoryLabel: "Male",
    description: "Grounded cinematic authority for documentaries and long-form essays.",
    tone: "Quiet authority",
    color: "Deep textured",
    rhythm: "Deliberate",
    prompt: createProductionPrompt({
      identity: "A mature Burmese man with grounded documentary authority, reflective intelligence and a composed cinematic presence",
      register: "deep but natural baritone, stable low register with restrained pitch movement",
      color: "dark, textured and resonant while remaining clean, intelligible and free of vocal fry",
      rhythm: "deliberate long-form cadence, spacious punctuation pauses, smooth continuity across sentences",
      articulation: "precise standard Burmese, firm consonants, full vowels and clear proper names",
      performance: "observant and serious with quiet emotional weight, never ominous, theatrical or exaggerated"
    }),
    speed: 0.9,
    inferenceTimesteps: 30,
  },
  {
    id: "burmese-learning-guide",
    name: "Curious Learning Boy",
    category: "child_male",
    categoryLabel: "Child · Male",
    description: "Clear, curious young voice for child-friendly lessons and stories.",
    tone: "Curious confidence",
    color: "Light clear",
    rhythm: "Playful steady",
    prompt: createProductionPrompt({
      identity: "A fictional Burmese boy around eleven years old with a curious, confident and respectful learning-guide personality",
      register: "naturally youthful medium-high register, stable and comfortable without forced pitch",
      color: "light, clear and warm, with healthy resonance and no cartoon exaggeration",
      rhythm: "playful but steady pace, short learning pauses, smooth complete sentences without rushing",
      articulation: "age-natural but highly intelligible Burmese, clean vowels and simple expressive phrasing",
      performance: "genuinely curious and encouraging, modest excitement, believable child delivery rather than an adult imitation"
    }),
    speed: 1,
    inferenceTimesteps: 24,
  },
  {
    id: "burmese-gentle-guide",
    name: "Gentle Story Girl",
    category: "child_female",
    categoryLabel: "Child · Female",
    description: "Soft, expressive young voice for gentle stories and learning content.",
    tone: "Gentle wonder",
    color: "Soft luminous",
    rhythm: "Relaxed story",
    prompt: createProductionPrompt({
      identity: "A fictional Burmese girl around eleven years old with a gentle, imaginative and self-assured story-reading personality",
      register: "natural youthful high-mid register with smooth pitch motion and no sharp peaks",
      color: "soft, luminous and clear, lightly warm without whispering or excessive breathiness",
      rhythm: "relaxed story pace, meaningful short pauses, flowing phrases that remain easy for children to follow",
      articulation: "clean age-natural Burmese pronunciation, rounded vowels and soft but distinct consonants",
      performance: "quiet wonder and sincere warmth, expressive without becoming sing-song, childish or theatrical"
    }),
    speed: 0.9,
    inferenceTimesteps: 26,
  },
] as const;

export function getVoiceDesignPreset(id: string | undefined) {
  return BURMESE_VOICE_DESIGN_PRESETS.find((preset) => preset.id === id);
}
