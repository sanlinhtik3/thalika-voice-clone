"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CirclePlay, Gamepad2, Info, ListPlus, LockKeyhole, Plus, Radio, RotateCcw, Sparkles, Trash2, UserRoundPlus } from "lucide-react";
import { StudioPageShell } from "@/components/StudioPageShell";
import { detectScriptLanguage } from "@/lib/language-utils";
import {
  buildNpcActingPrompt,
  buildNpcStyleControl,
  createNpcDialogueLine,
  parseNpcDialogueBatch,
  type NpcActingIntensity,
  type NpcCharacter,
  type NpcDialogueLine,
} from "@/lib/game-npc";
import type { BurmeseNormalizationResult, VoiceEmotion } from "@/lib/types";

type LineResult = {
  status: "idle" | "queued" | "generating" | "completed" | "failed";
  jobId?: string;
  audioUrl?: string;
  filename?: string;
  error?: string;
  completedChunks?: number;
  totalChunks?: number;
  progressMessage?: string;
};

type PreparedLine = Pick<BurmeseNormalizationResult, "normalizedScript" | "lexiconRevision" | "changes">;

const emotionOptions: VoiceEmotion[] = ["neutral", "calm", "energetic", "dramatic"];
const intensityOptions: NpcActingIntensity[] = ["subtle", "natural", "strong"];

function resultLabel(result?: LineResult) {
  if (!result || result.status === "idle") return "Ready";
  if (result.status === "queued") return "Queued";
  if (result.status === "generating") return "Generating";
  if (result.status === "completed") return "Complete";
  return "Failed";
}

export default function NpcStudioPage() {
  const [characters, setCharacters] = useState<NpcCharacter[]>([]);
  const [lines, setLines] = useState<NpcDialogueLine[]>([]);
  const [results, setResults] = useState<Record<string, LineResult>>({});
  const [batchText, setBatchText] = useState("");
  const [prepared, setPrepared] = useState<Record<string, PreparedLine>>({});
  const [pronunciationApproved, setPronunciationApproved] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [autoPlay, setAutoPlay] = useState(false);
  const [error, setError] = useState("");
  const [showNewCharacter, setShowNewCharacter] = useState(false);
  const [showWarnings, setShowWarnings] = useState(false);
  const [queueProgress, setQueueProgress] = useState({ completed: 0, total: 0, currentLineId: "", message: "" });
  const anchoredCharacterIdsRef = useRef(new Set<string>());
  const [newCharacter, setNewCharacter] = useState({
    name: "",
    description: "",
    voicePrompt: "",
    defaultEmotion: "calm" as VoiceEmotion,
    defaultPace: 1,
    inferenceTimesteps: 20,
  });

  const loadCharacters = useCallback(async () => {
    const response = await fetch("/api/npc/characters", { cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not load NPC characters.");
    setCharacters(data.characters);
    anchoredCharacterIdsRef.current = new Set(
      (data.characters as NpcCharacter[]).filter((character) => character.voiceAnchor).map((character) => character.id),
    );
    setLines((current) => current.length || !data.characters.length ? current : [createNpcDialogueLine(data.characters[0])]);
  }, []);

  useEffect(() => {
    void loadCharacters().catch((caught) => setError(caught instanceof Error ? caught.message : "Could not load NPC characters."));
  }, [loadCharacters]);

  const validLines = useMemo(() => lines.filter((line) => line.text.trim().length >= 10), [lines]);
  const hasBurmeseLines = validLines.some((line) => detectScriptLanguage(line.text).code === "my");

  function updateLine(id: string, patch: Partial<NpcDialogueLine>) {
    setLines((current) => current.map((line) => line.id === id ? { ...line, ...patch } : line));
    setPrepared({});
    setPronunciationApproved(false);
    setResults((current) => ({ ...current, [id]: { status: "idle" } }));
  }

  function changeLineCharacter(lineId: string, characterId: string) {
    const character = characters.find((item) => item.id === characterId);
    if (!character) return;
    updateLine(lineId, {
      characterId,
      emotion: character.defaultEmotion,
      pace: character.defaultPace,
    });
  }

  async function preparePronunciation() {
    setPreparing(true);
    setError("");
    try {
      const entries = await Promise.all(validLines.map(async (line) => {
        if (detectScriptLanguage(line.text).code !== "my") return [line.id, undefined] as const;
        const response = await fetch("/api/burmese/normalize", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ script: line.text }),
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not prepare Burmese dialogue.");
        return [line.id, data as PreparedLine] as const;
      }));
      setPrepared(entries.reduce<Record<string, PreparedLine>>((output, [id, value]) => {
        if (value) output[id] = value;
        return output;
      }, {}));
      setPronunciationApproved(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not prepare dialogue.");
    } finally {
      setPreparing(false);
    }
  }

  async function pollJob(jobId: string, lineId: string) {
    const deadline = Date.now() + 10 * 60_000;
    while (Date.now() < deadline) {
      const response = await fetch(`/api/history/${encodeURIComponent(jobId)}`, { cache: "no-store" });
      const job = await response.json();
      if (!response.ok) throw new Error(job.error || "Could not read NPC generation status.");
      setResults((current) => ({
        ...current,
        [lineId]: {
          ...current[lineId],
          status: "generating",
          jobId,
          completedChunks: job.completedChunks || 0,
          totalChunks: job.totalChunks || 0,
          progressMessage: job.progressMessage || "Rendering NPC dialogue…",
        },
      }));
      setQueueProgress((current) => ({ ...current, currentLineId: lineId, message: job.progressMessage || "Rendering NPC dialogue…" }));
      if (job.status === "completed" && job.audioUrl) return job as { audioUrl: string; audioFile: string };
      if (job.status === "failed") throw new Error(job.error || "NPC line generation failed.");
      await new Promise((resolve) => window.setTimeout(resolve, document.visibilityState === "hidden" ? 5_000 : 1_000));
    }
    throw new Error("NPC line generation timed out.");
  }

  async function generateLine(line: NpcDialogueLine) {
    try {
      const character = characters.find((item) => item.id === line.characterId);
      if (!character) throw new Error("Choose an NPC character for every line.");
      const normalized = prepared[line.id];
      const isBurmese = detectScriptLanguage(line.text).code === "my";
      if (isBurmese && (!pronunciationApproved || !normalized)) throw new Error("Approve Burmese pronunciation before generation.");

      const hasVoiceAnchor = anchoredCharacterIdsRef.current.has(character.id);
      setResults((current) => ({ ...current, [line.id]: { status: "generating" } }));
      const response = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: `NPC · ${character.name}`,
          script: normalized?.normalizedScript || line.text,
          provider: "voxcpm2",
          format: "wav",
          speed: line.pace,
          emotion: line.emotion,
          cloneMode: "high_fidelity",
          cloneStrength: 2,
          inferenceTimesteps: character.inferenceTimesteps,
          denoiseReference: false,
          normalizeText: true,
          voiceDescription: hasVoiceAnchor ? buildNpcStyleControl(line) : buildNpcActingPrompt(character, line),
          voiceIdentityKey: character.id,
          normalizationApproved: isBurmese,
          approvedNormalizedScript: normalized?.normalizedScript,
          lexiconRevision: normalized?.lexiconRevision,
          productionMode: "game_npc",
          npcCharacterId: character.id,
          npcLineId: line.id,
        }),
      });
      const started = await response.json();
      if (!response.ok) throw new Error(started.error || "Could not start NPC line generation.");
      setResults((current) => ({ ...current, [line.id]: { status: "generating", jobId: started.jobId } }));
      const completed = await pollJob(started.jobId, line.id);
      const result = { status: "completed" as const, jobId: started.jobId, audioUrl: completed.audioUrl, filename: completed.audioFile };
      setResults((current) => ({ ...current, [line.id]: result }));
      if (!hasVoiceAnchor) {
        const anchorResponse = await fetch(`/api/npc/characters/${encodeURIComponent(character.id)}/anchor`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sourceJobId: started.jobId,
            referenceText: normalized?.normalizedScript || line.text,
          }),
        });
        const anchorData = await anchorResponse.json();
        if (!anchorResponse.ok) throw new Error(anchorData.error || "Could not lock the NPC character voice.");
        anchoredCharacterIdsRef.current.add(character.id);
        setCharacters((current) => current.map((item) => item.id === character.id
          ? { ...item, voiceAnchor: { createdAt: anchorData.anchor.createdAt, sourceJobId: anchorData.anchor.sourceJobId } }
          : item));
      }
      if (autoPlay) void new Audio(result.audioUrl).play().catch(() => undefined);
      return result;
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "NPC line generation failed.";
      setResults((current) => ({ ...current, [line.id]: { ...current[line.id], status: "failed", error: message } }));
      throw caught;
    }
  }

  async function generateBatch(targetLines = validLines) {
    if (!targetLines.length || generating) return;
    setGenerating(true);
    setError("");
    setQueueProgress({ completed: 0, total: targetLines.length, currentLineId: "", message: "Checking the local VoxCPM2 engine…" });
    try {
      const healthResponse = await fetch("/api/providers/voxcpm2/health", { cache: "no-store" });
      const health = await healthResponse.json();
      if (!healthResponse.ok || !health.ok) throw new Error("Start the local VoxCPM2 engine from Voice Over before rendering NPC dialogue.");
      setResults((current) => ({
        ...current,
        ...Object.fromEntries(targetLines.map((line) => [line.id, { status: "queued" as const }])),
      }));
      for (const [index, line] of targetLines.entries()) {
        setQueueProgress({ completed: index, total: targetLines.length, currentLineId: line.id, message: `Rendering line ${index + 1} of ${targetLines.length}.` });
        await generateLine(line);
        setQueueProgress({ completed: index + 1, total: targetLines.length, currentLineId: "", message: `Completed line ${index + 1} of ${targetLines.length}.` });
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "NPC dialogue generation failed.");
      setResults((current) => Object.fromEntries(Object.entries(current).map(([id, result]) => [id, result.status === "queued" ? { status: "idle" } : result])));
    } finally {
      setGenerating(false);
    }
  }

  async function resetCharacterVoice(character: NpcCharacter) {
    if (!character.voiceAnchor || !window.confirm(`Reset the locked voice for ${character.name}? The next rendered line will design a new identity.`)) return;
    setError("");
    const response = await fetch(`/api/npc/characters/${encodeURIComponent(character.id)}/anchor`, { method: "DELETE" });
    const data = await response.json();
    if (!response.ok) {
      setError(data.error || "Could not reset the NPC voice.");
      return;
    }
    anchoredCharacterIdsRef.current.delete(character.id);
    setCharacters((current) => current.map((item) => item.id === character.id ? { ...item, voiceAnchor: undefined } : item));
  }

  function importBatch() {
    const imported = parseNpcDialogueBatch(batchText, characters);
    if (!imported.length) return;
    setLines(imported);
    setPrepared({});
    setPronunciationApproved(false);
    setResults({});
  }

  async function saveCharacter() {
    setError("");
    const response = await fetch("/api/npc/characters", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(newCharacter),
    });
    const data = await response.json();
    if (!response.ok) {
      setError(data.error || "Could not save NPC character.");
      return;
    }
    setShowNewCharacter(false);
    setNewCharacter({ name: "", description: "", voicePrompt: "", defaultEmotion: "calm", defaultPace: 1, inferenceTimesteps: 20 });
    await loadCharacters();
  }

  async function deleteCharacter(character: NpcCharacter) {
    if (character.builtin || !window.confirm(`Delete ${character.name}?`)) return;
    const response = await fetch(`/api/npc/characters/${encodeURIComponent(character.id)}`, { method: "DELETE" });
    if (!response.ok) {
      const data = await response.json();
      setError(data.error || "Could not delete character.");
      return;
    }
    const fallback = characters.find((item) => item.builtin);
    if (fallback) setLines((current) => current.map((line) => line.characterId === character.id ? { ...line, characterId: fallback.id, emotion: fallback.defaultEmotion, pace: fallback.defaultPace } : line));
    await loadCharacters();
  }

  const activeLineResult = queueProgress.currentLineId ? results[queueProgress.currentLineId] : undefined;
  const activeLineFraction = activeLineResult?.totalChunks
    ? Math.min(1, (activeLineResult.completedChunks || 0) / activeLineResult.totalChunks)
    : 0;
  const queuePercent = queueProgress.total
    ? Math.round(((queueProgress.completed + activeLineFraction) / queueProgress.total) * 100)
    : 0;

  return (
    <StudioPageShell
      activeTab="npc"
      badge="Game dialogue production"
      title="Game NPC Studio"
      description="Build reusable Burmese characters, direct each line, and hear dialogue as the local queue completes."
      aside={<div className="studio-card-bg flex items-center gap-3 rounded-[1.8rem] border border-white/10 px-4 py-3"><Radio size={18} className="text-studio-accent" /><div><p className="text-sm font-semibold text-studio-text">Progressive live queue</p><p className="text-xs text-studio-muted">One line becomes playable while the next renders.</p></div></div>}
    >
      <div className="grid gap-5 p-4 sm:p-6 xl:grid-cols-[340px_minmax(0,1fr)]">
        <aside className="grid content-start gap-5">
          <section className="studio-card-bg rounded-[2rem] border border-white/10 p-5">
            <div className="flex items-center justify-between gap-3">
              <div><h2 className="text-lg font-semibold text-studio-text">Character Library</h2><p className="text-sm text-studio-muted">{characters.length} local identities</p></div>
              <button type="button" onClick={() => setShowNewCharacter((value) => !value)} aria-label="Add NPC character" className="grid h-10 w-10 place-items-center rounded-2xl bg-studio-accent text-white"><UserRoundPlus size={18} /></button>
            </div>
            {showNewCharacter && (
              <div className="studio-nested-card-bg mt-4 grid gap-3 rounded-2xl border border-white/10 p-3">
                <input value={newCharacter.name} onChange={(event) => setNewCharacter((value) => ({ ...value, name: event.target.value }))} placeholder="Character name" className="studio-control-bg rounded-xl border border-white/10 px-3 py-2 text-sm" />
                <input value={newCharacter.description} onChange={(event) => setNewCharacter((value) => ({ ...value, description: event.target.value }))} placeholder="Short role description" className="studio-control-bg rounded-xl border border-white/10 px-3 py-2 text-sm" />
                <textarea value={newCharacter.voicePrompt} maxLength={1000} onChange={(event) => setNewCharacter((value) => ({ ...value, voicePrompt: event.target.value }))} placeholder="Describe gender, age, pitch, timbre, resonance, Burmese diction and rhythm…" className="studio-control-bg min-h-28 rounded-xl border border-white/10 px-3 py-2 text-sm" />
                <button type="button" onClick={() => void saveCharacter()} disabled={!newCharacter.name.trim() || newCharacter.voicePrompt.trim().length < 20} className="rounded-xl bg-studio-accent px-3 py-2 text-sm font-semibold text-white disabled:opacity-40">Save Character</button>
              </div>
            )}
            <div className="mt-4 grid gap-2">
              {characters.map((character) => (
                <article key={character.id} className="studio-soft-chip-bg rounded-2xl border border-white/10 p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div><h3 className="text-sm font-semibold text-studio-text">{character.name}</h3><p className="mt-1 text-xs leading-5 text-studio-muted">{character.description}</p></div>
                    {!character.builtin && <button type="button" onClick={() => void deleteCharacter(character)} aria-label={`Delete ${character.name}`} className="text-red-500"><Trash2 size={15} /></button>}
                  </div>
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-1 text-[10px] font-bold ${character.voiceAnchor ? "border-emerald-300 bg-emerald-50 text-emerald-800" : "border-amber-300 bg-amber-50 text-amber-800"}`}>
                      {character.voiceAnchor ? <LockKeyhole size={11} /> : <Sparkles size={11} />}
                      {character.voiceAnchor ? "Voice locked" : "Design pending"}
                    </span>
                    <span className="text-[11px] font-semibold text-studio-accent">CFG 2.0 · {character.inferenceTimesteps} steps</span>
                  </div>
                  {character.voiceAnchor && (
                    <button type="button" onClick={() => void resetCharacterVoice(character)} className="mt-2 inline-flex items-center gap-1 text-[11px] font-semibold text-studio-muted hover:text-red-600">
                      <RotateCcw size={12} /> Reset voice identity
                    </button>
                  )}
                </article>
              ))}
            </div>
          </section>
        </aside>

        <div className="grid content-start gap-5">
          <section className="studio-card-bg rounded-[2rem] border border-white/10 p-5">
            <div className="flex items-center gap-3"><ListPlus size={18} className="text-studio-accent" /><div><h2 className="text-lg font-semibold text-studio-text">Dialogue Batch</h2><p className="text-sm text-studio-muted">Use “Character: dialogue” on each line.</p></div></div>
            <textarea value={batchText} onChange={(event) => setBatchText(event.target.value)} placeholder={'The Guardian: ဒီနေရာက မင်းထင်သလို မလွယ်ဘူး။\nThe Guide: ရှေ့က လမ်းခွဲမှာ ဘယ်ဘက်ကို သွားပါ။'} className="studio-control-bg mt-4 min-h-28 w-full rounded-2xl border border-white/10 px-4 py-3 text-sm text-studio-text outline-none focus:border-studio-accent" />
            <button type="button" onClick={importBatch} disabled={!batchText.trim()} className="mt-3 inline-flex items-center gap-2 rounded-xl border border-studio-accent/30 px-3 py-2 text-sm font-semibold text-emerald-800 disabled:opacity-40"><ListPlus size={15} /> Import Lines</button>
          </section>

          <section className="studio-card-bg rounded-[2rem] border border-white/10 p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div><h2 className="text-lg font-semibold text-studio-text">Acting Direction</h2><p className="text-sm text-studio-muted">{validLines.length} ready · {lines.length} total</p></div>
              <button type="button" onClick={() => characters[0] && setLines((current) => [...current, createNpcDialogueLine(characters[0], current.length)])} disabled={!characters.length} aria-label="Add dialogue line" className="inline-flex items-center gap-2 rounded-xl border border-white/10 px-3 py-2 text-sm font-semibold text-studio-text"><Plus size={15} /> Add line</button>
            </div>
            <div className="mt-4 grid gap-3">
              {lines.map((line, index) => {
                const result = results[line.id];
                return (
                  <article key={line.id} className="studio-nested-card-bg rounded-[1.7rem] border border-white/10 p-4">
                    <div className="grid gap-3 lg:grid-cols-[minmax(150px,0.7fr)_minmax(0,1.5fr)]">
                      <div className="grid content-start gap-2">
                        <div className="flex items-center justify-between"><span className="text-xs font-semibold text-studio-accent">LINE {index + 1}</span><span className="text-xs text-studio-muted">{resultLabel(result)}</span></div>
                        <select value={line.characterId} onChange={(event) => changeLineCharacter(line.id, event.target.value)} className="studio-control-bg rounded-xl border border-white/10 px-3 py-2 text-sm text-studio-text">{characters.map((character) => <option key={character.id} value={character.id}>{character.name}</option>)}</select>
                        <div className="grid grid-cols-2 gap-2">
                          <select value={line.emotion} onChange={(event) => updateLine(line.id, { emotion: event.target.value as VoiceEmotion })} className="studio-control-bg rounded-xl border border-white/10 px-2 py-2 text-xs">{emotionOptions.map((emotion) => <option key={emotion}>{emotion}</option>)}</select>
                          <select value={line.intensity} onChange={(event) => updateLine(line.id, { intensity: event.target.value as NpcActingIntensity })} className="studio-control-bg rounded-xl border border-white/10 px-2 py-2 text-xs">{intensityOptions.map((intensity) => <option key={intensity}>{intensity}</option>)}</select>
                        </div>
                        <label className="grid gap-1 text-xs text-studio-muted"><span className="flex justify-between">Pace <b>{line.pace.toFixed(1)}x</b></span><input type="range" min="0.8" max="1.2" step="0.1" value={line.pace} onChange={(event) => updateLine(line.id, { pace: Number(event.target.value) })} className="accent-studio-accent" /></label>
                      </div>
                      <div className="grid gap-2">
                        <textarea value={line.text} onChange={(event) => updateLine(line.id, { text: event.target.value })} placeholder="NPC dialogue..." className="studio-control-bg min-h-28 rounded-2xl border border-white/10 px-3 py-3 text-sm text-studio-text" />
                        <div className="flex flex-wrap items-center gap-2">
                          <button type="button" onClick={() => void generateBatch([line])} disabled={generating || line.text.trim().length < 10 || (detectScriptLanguage(line.text).code === "my" && !pronunciationApproved)} className="inline-flex items-center gap-2 rounded-xl bg-studio-accent px-3 py-2 text-xs font-semibold text-white disabled:opacity-40"><CirclePlay size={14} /> Render line</button>
                          <button type="button" onClick={() => setLines((current) => current.filter((item) => item.id !== line.id))} disabled={generating} aria-label={`Remove line ${index + 1}`} className="grid h-8 w-8 place-items-center rounded-xl border border-red-200 text-red-500 disabled:opacity-40"><Trash2 size={14} /></button>
                          {result?.audioUrl && <audio controls preload="metadata" src={result.audioUrl} className="h-9 min-w-0 flex-1" />}
                        </div>
                        {result?.status === "generating" && (
                          <div className="grid gap-1.5" aria-live="polite">
                            <div className="flex items-center justify-between gap-3 text-[11px] text-studio-muted">
                              <span className="min-w-0 truncate">{result.progressMessage || "Preparing NPC audio…"}</span>
                              <span className="shrink-0 tabular-nums">{result.totalChunks ? `${result.completedChunks || 0}/${result.totalChunks}` : "Starting"}</span>
                            </div>
                            <div className="h-1.5 overflow-hidden rounded-full bg-black/10">
                              <div className="h-full rounded-full bg-studio-accent transition-[width] duration-300" style={{ width: `${result.totalChunks ? Math.round(((result.completedChunks || 0) / result.totalChunks) * 100) : 6}%` }} />
                            </div>
                          </div>
                        )}
                        {result?.error && <p className="text-xs text-red-600">{result.error}</p>}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          </section>

          <section className="studio-card-bg rounded-[2rem] border border-white/10 p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div><h2 className="text-lg font-semibold text-studio-text">Live Queue</h2><p className="text-sm text-studio-muted">Sequential local rendering keeps character identity stable.</p></div>
              <div className="flex items-center gap-2">
                <label className="inline-flex items-center gap-2 text-sm text-studio-muted"><input type="checkbox" checked={autoPlay} onChange={(event) => setAutoPlay(event.target.checked)} className="accent-studio-accent" /> Auto-play ready lines</label>
                <button type="button" onClick={() => setShowWarnings((value) => !value)} aria-label="NPC rendering information" aria-expanded={showWarnings} className="grid h-9 w-9 place-items-center rounded-full border border-white/10 text-studio-muted hover:text-studio-accent"><Info size={17} /></button>
              </div>
            </div>
            {showWarnings && (
              <div className="studio-nested-card-bg mt-4 rounded-2xl border border-amber-300/60 p-4 text-xs leading-5 text-studio-muted">
                <p className="font-semibold text-studio-text">Identity Lock and model warnings</p>
                <ul className="mt-2 grid list-disc gap-1.5 pl-4">
                  <li>The first successful line creates this character&apos;s local canonical WAV. Choose a natural line because it becomes the identity anchor.</li>
                  <li>Later lines use VoxCPM2 reference cloning plus concise Style Control. CFG stays at the documented 2.0 default; quality steps remain inside the recommended 4–30 range.</li>
                  <li>Extreme emotion or pace can still loosen similarity. Use Natural or Subtle acting when consistent identity matters most.</li>
                  <li>Style Control is a model instruction tag, not dialogue. If a control word is ever spoken, stop the batch, use Natural acting, and render that line again.</li>
                  <li>Reset voice identity only when you intentionally want VoxCPM2 to design a different actor.</li>
                  <li>Voice Design is creative and can vary between runs; deterministic seed alone cannot lock age, gender or timbre without a reference anchor.</li>
                </ul>
              </div>
            )}
            {hasBurmeseLines && (
              <button type="button" onClick={() => void preparePronunciation()} disabled={preparing || generating || !validLines.length} className={`mt-4 rounded-xl border px-4 py-2 text-sm font-semibold ${pronunciationApproved ? "border-emerald-300 bg-emerald-50 text-emerald-800" : "border-amber-300 bg-amber-50 text-amber-800"}`}>{preparing ? "Preparing…" : pronunciationApproved ? "Burmese pronunciation approved" : "Review & approve Burmese pronunciation"}</button>
            )}
            <button type="button" onClick={() => void generateBatch()} disabled={generating || !validLines.length || (hasBurmeseLines && !pronunciationApproved)} className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-[1.5rem] bg-studio-accent px-5 py-4 font-semibold text-white disabled:opacity-40"><Gamepad2 size={18} /> {generating ? "Rendering dialogue…" : "Generate Dialogue Batch"}</button>
            {(generating || queueProgress.total > 0) && (
              <div className="mt-4 grid gap-2" aria-live="polite">
                <div className="flex items-center justify-between gap-3 text-xs text-studio-muted">
                  <span>{queueProgress.message || "Ready to render dialogue."}</span>
                  <span className="shrink-0 font-semibold tabular-nums text-studio-text">{queuePercent}% · {queueProgress.completed}/{queueProgress.total} lines</span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-black/10" role="progressbar" aria-label="NPC dialogue rendering progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={queuePercent}>
                  <div className="h-full rounded-full bg-studio-accent transition-[width] duration-300" style={{ width: `${queuePercent}%` }} />
                </div>
              </div>
            )}
            {error && <p className="mt-3 text-sm font-medium text-red-600">{error}</p>}
            <p className="mt-3 text-xs leading-5 text-studio-muted">Live Queue delivers completed WAV lines progressively. The current VoxCPM2 server is file-based, so this is not token-level waveform streaming.</p>
          </section>
        </div>
      </div>
    </StudioPageShell>
  );
}
