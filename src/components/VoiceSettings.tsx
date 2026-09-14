"use client";

import { Gauge, Plus, RefreshCw, Save, Server, Settings, SlidersHorizontal, Sparkles, Trash2, UploadCloud, Wand2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { assessReferenceAudio } from "@/lib/reference-audio-quality";
import { MAX_VOICE_DESCRIPTION_CHARACTERS } from "@/lib/script-limits";
import { BURMESE_VOICE_DESIGN_PRESETS, getVoiceDesignPreset } from "@/lib/voice-design-presets";
import { StatusDot, type StatusTone } from "@/components/StatusDot";
import type { BurmeseLexiconEntry, ReferenceAudioPayload, ReferenceQualityReport, VoiceProfileSummary, VoiceProvider } from "@/lib/types";

export type ProviderHealthStatus = "connected" | "timeout" | "rate_limited" | "unavailable" | "invalid_response";

export interface ProviderHealth {
  ok: boolean;
  status: ProviderHealthStatus;
  backend?: "local" | "huggingface-space";
  message: string;
  baseUrl?: string;
  latencyMs?: number;
  checkedAt?: string;
}

function isLocalUrl(url?: string) {
  return Boolean(url && /localhost|127\.0\.0\.1|0\.0\.0\.0/.test(url));
}

interface VoiceSettingsProps {
  provider: VoiceProvider;
  voiceMode: "clone" | "design";
  onVoiceModeChange: (value: "clone" | "design") => void;
  voiceDescription: string;
  onVoiceDescriptionChange: (value: string) => void;
  selectedVoiceDesignPresetId?: string;
  onVoiceDesignPresetChange: (id?: string) => void;
  speed: number;
  cloneStrength: number;
  /** Whether VoxCPM's own number/symbol normalizer can apply to this script (English/Chinese only). */
  modelNormalizerApplies: boolean;
  inferenceTimesteps: number;
  denoiseReference: boolean;
  normalizeText: boolean;
  referenceAudio?: ReferenceAudioPayload;
  referenceText: string;
  referenceQualityReport?: ReferenceQualityReport;
  profiles: VoiceProfileSummary[];
  selectedProfileId?: string;
  referenceAudioError?: string;
  providerHealth?: ProviderHealth;
  providerHealthLoading?: boolean;
  onSpeedChange: (value: number) => void;
  onCloneStrengthChange: (value: number) => void;
  onInferenceTimestepsChange: (value: number) => void;
  onDenoiseReferenceChange: (value: boolean) => void;
  onNormalizeTextChange: (value: boolean) => void;
  onReferenceAudioChange: (file: File | null) => void;
  onReferenceTextChange: (value: string) => void;
  onProfileSelect: (id: string) => void;
  onProfileSave: (name: string, consent: boolean) => void;
  onProfileDelete: () => void;
  onLexiconSaved: () => void;
  onRefreshProviderHealth?: () => void;
}

const CLONE_STRENGTH_PRESETS = [
  { label: "Natural", value: 1.7, short: "expressive", hint: "Freer, more expressive delivery; can drift further from the reference." },
  { label: "Balanced", value: 2.0, short: "model default", hint: "VoxCPM2's recommended guidance value." },
  { label: "High fidelity", value: 2.5, short: "closest", hint: "Closest to the reference and steadier across segments; can sound stiffer." },
] as const;

const healthLabel: Record<ProviderHealthStatus, string> = {
  connected: "connected",
  timeout: "timeout",
  rate_limited: "rate limited",
  unavailable: "unavailable",
  invalid_response: "invalid response"
};

const healthClassName: Record<ProviderHealthStatus, string> = {
  connected: "border-emerald-300/45 bg-emerald-400/10 text-emerald-800",
  timeout: "border-amber-300/45 bg-amber-400/10 text-amber-800",
  rate_limited: "border-amber-300/45 bg-amber-400/10 text-amber-800",
  unavailable: "border-red-300/50 bg-red-400/10 text-red-700",
  invalid_response: "border-red-300/50 bg-red-400/10 text-red-700"
};

// Tone + pulse for the StatusDot alongside the health badge. Transient states pulse (the endpoint
// is reachable but degraded — retrying); settled states are steady; failures are steady red.
const healthTone: Record<ProviderHealthStatus, { tone: StatusTone; pulse: boolean }> = {
  connected: { tone: "success", pulse: false },
  timeout: { tone: "warning", pulse: true },
  rate_limited: { tone: "warning", pulse: true },
  unavailable: { tone: "danger", pulse: false },
  invalid_response: { tone: "danger", pulse: false }
};

export function VoiceSettings({
  provider,
  voiceMode,
  onVoiceModeChange,
  voiceDescription,
  onVoiceDescriptionChange,
  selectedVoiceDesignPresetId,
  onVoiceDesignPresetChange,
  speed,
  cloneStrength,
  modelNormalizerApplies,
  denoiseReference,
  normalizeText,
  referenceAudio,
  referenceText,
  referenceQualityReport,
  profiles,
  selectedProfileId,
  referenceAudioError,
  providerHealth,
  providerHealthLoading = false,
  onSpeedChange,
  onCloneStrengthChange,
  inferenceTimesteps,
  onInferenceTimestepsChange,
  onDenoiseReferenceChange,
  onNormalizeTextChange,
  onReferenceAudioChange,
  onReferenceTextChange,
  onProfileSelect,
  onProfileSave,
  onProfileDelete,
  onLexiconSaved,
  onRefreshProviderHealth
}: VoiceSettingsProps) {
  const referenceAssessment = assessReferenceAudio(referenceAudio);
  const isCloneProvider = provider === "voxcpm2";
  const [profileName, setProfileName] = useState("");
  const [profileConsent, setProfileConsent] = useState(false);
  const [lexiconOpen, setLexiconOpen] = useState(false);
  const [lexiconEntries, setLexiconEntries] = useState<BurmeseLexiconEntry[]>([]);
  const [lexiconError, setLexiconError] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [endpointSaving, setEndpointSaving] = useState(false);
  const [endpointNote, setEndpointNote] = useState("");
  const [localStatus, setLocalStatus] = useState<{
    configured: boolean;
    running: boolean;
    reachable: boolean;
    logTail?: string;
    progress?: string;
    logAgeMs?: number | null;
    setupHint?: string;
  }>({ configured: false, running: false, reachable: false });
  const [startupLog, setStartupLog] = useState("");

  const refreshLocalStatus = () =>
    fetch("/api/voxcpm-local", { cache: "no-store" })
      .then((response) => response.json())
      .then((data) => setLocalStatus(data))
      .catch(() => undefined);

  useEffect(() => {
    void fetch("/api/settings/voxcpm2-endpoint", { cache: "no-store" })
      .then((response) => response.json())
      .then((data) => setEndpoint(data.baseUrl || ""))
      .catch(() => undefined);
    void refreshLocalStatus();
  }, []);

  useEffect(() => {
    if (!providerHealth?.ok || providerHealth.backend !== "local") return;
    setLocalStatus((current) => ({ ...current, configured: true, running: true, reachable: true }));
    setEndpointNote((current) =>
      current.startsWith("Starting local VoxCPM2") ? "Local VoxCPM2 is connected." : current,
    );
  }, [providerHealth]);

  // Poll while starting. A fixed deadline was wrong both ways: a first run downloads ~5GB of weights
  // and can legitimately take longer than any timer, while a crashed launcher should be reported
  // at once. So the wait ends only when the launcher log has gone quiet for STALL_MS (a stall) or
  // the process has exited; until then the latest download/load progress line is shown.
  useEffect(() => {
    if (!localStatus.running || localStatus.reachable) return;
    const STALL_MS = 5 * 60 * 1000;
    const timer = window.setInterval(() => {
      void fetch("/api/voxcpm-local", { cache: "no-store" })
        .then((response) => response.json())
        .then((data) => {
          setLocalStatus(data);
          if (!data.running && !data.reachable) {
            window.clearInterval(timer);
            setEndpointNote("The local VoxCPM2 server stopped before it became reachable.");
            setStartupLog(data.logTail || "");
          } else if (!data.reachable && typeof data.logAgeMs === "number" && data.logAgeMs > STALL_MS) {
            window.clearInterval(timer);
            setEndpointNote("Local VoxCPM2 has made no progress for 5 minutes. See the launcher output below.");
            setStartupLog(data.logTail || "");
          }
        })
        .catch(() => undefined);
      onRefreshProviderHealth?.();
    }, 2_000);
    return () => window.clearInterval(timer);
  }, [localStatus.reachable, localStatus.running, onRefreshProviderHealth]);

  async function saveEndpoint(url: string) {
    setEndpointSaving(true);
    setEndpointNote("");
    try {
      const response = await fetch("/api/settings/voxcpm2-endpoint", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseUrl: url })
      });
      const data = await response.json();
      if (!response.ok) {
        setEndpointNote(data.error || "Could not save the endpoint.");
        return;
      }
      if (data.baseUrl) setEndpoint(data.baseUrl);
      setEndpointNote(`Saved. Checking ${data.baseUrl} …`);
      onRefreshProviderHealth?.();
      await refreshLocalStatus();
    } finally {
      setEndpointSaving(false);
    }
  }

  async function startLocal() {
    setEndpointSaving(true);
    setEndpointNote("");
    try {
      setStartupLog("");
      const response = await fetch("/api/voxcpm-local", { method: "POST" });
      const data = await response.json();
      if (!response.ok) {
        setEndpointNote(data.error || "Could not start local VoxCPM.");
        setStartupLog(data.detail || "");
        return;
      }
      await saveEndpoint("http://localhost:7860");
      setEndpointNote(
        data.alreadyRunning
          ? "Local VoxCPM2 is connected."
          : "Starting local VoxCPM2. The first model load can take several minutes."
      );
      await refreshLocalStatus();
    } finally {
      setEndpointSaving(false);
    }
  }

  async function stopLocal() {
    setEndpointSaving(true);
    try {
      const response = await fetch("/api/voxcpm-local", { method: "DELETE" });
      const data = await response.json().catch(() => ({}));
      setEndpointNote(data.error || "Local VoxCPM stopped.");
      await refreshLocalStatus();
    } finally {
      setEndpointSaving(false);
    }
  }

  useEffect(() => {
    if (!lexiconOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setLexiconOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [lexiconOpen]);

  useEffect(() => {
    if (!lexiconOpen) return;
    void fetch("/api/settings/burmese-lexicon", { cache: "no-store" })
      .then((response) => response.json())
      .then((data) => setLexiconEntries(data.entries || []))
      .catch(() => setLexiconError("Could not load the Burmese lexicon."));
  }, [lexiconOpen]);

  async function saveLexicon() {
    setLexiconError("");
    const response = await fetch("/api/settings/burmese-lexicon", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ entries: lexiconEntries })
    });
    const data = await response.json();
    if (!response.ok) {
      setLexiconError(data.error || "Could not save the Burmese lexicon.");
      return;
    }
    setLexiconOpen(false);
    onLexiconSaved();
  }

  return (
    <section className="studio-card-bg rounded-[2.2rem] border border-white/10 p-5">
      <div className="flex items-center gap-3">
        <div className="grid h-10 w-10 place-items-center rounded-2xl bg-studio-accent/10 text-studio-accent">
          <SlidersHorizontal size={19} />
        </div>
        <div>
          <h2 className="text-lg font-semibold text-studio-text">Voice Settings</h2>
        </div>
      </div>
      <div className="mt-5 grid gap-4">
        {/* <div className="grid gap-2 text-sm font-medium text-studio-muted">
          Engine
          <div className="studio-control-bg rounded-2xl border border-white/10 px-3 py-3 text-studio-text">
            VoxCPM2 Multilingual
            <span className="ml-2 text-xs font-normal text-studio-muted">Burmese pronunciation QA applies automatically</span>
          </div>
        </div> */}

        {isCloneProvider && (
          <div className="grid gap-4">
            <section className="grid gap-3 border-t border-studio-border/40 pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 text-sm font-semibold text-studio-text">
                  <Server size={15} /> VoxCPM endpoint
                </span>
                <div className="flex items-center gap-2">
                  <span
                    className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-semibold ${providerHealth
                      ? healthClassName[providerHealth.status]
                      : "border-slate-300 bg-slate-100 text-slate-600"
                    }`}
                  >
                    <StatusDot
                      tone={
                        providerHealthLoading
                          ? "warning"
                          : providerHealth
                            ? healthTone[providerHealth.status].tone
                            : "idle"
                      }
                      pulse={
                        providerHealthLoading
                          ? true
                          : providerHealth
                            ? healthTone[providerHealth.status].pulse
                            : false
                      }
                    />
                    {providerHealthLoading
                      ? "Checking..."
                      : providerHealth
                        ? `${isLocalUrl(providerHealth.baseUrl) ? "Local" : "HF"} ${healthLabel[providerHealth.status]}`
                        : "Not checked"}
                  </span>
                  {onRefreshProviderHealth && (
                    <button
                      type="button"
                      onClick={onRefreshProviderHealth}
                      disabled={providerHealthLoading}
                      className="grid h-8 w-8 place-items-center rounded-full border border-white/10 bg-white/35 text-studio-muted transition hover:text-studio-text disabled:opacity-50"
                      aria-label="Refresh VoxCPM2 backend health"
                    >
                      <RefreshCw size={14} className={providerHealthLoading ? "animate-spin" : ""} />
                    </button>
                  )}
                </div>
              </div>
              <p className="text-xs leading-relaxed text-studio-muted">
                {providerHealth?.message || "Checks the managed local VoxCPM2 engine before generation."}
                {providerHealth?.latencyMs !== undefined && providerHealth.latencyMs > 0
                  ? ` ${providerHealth.latencyMs}ms.`
                  : ""}
              </p>
              <div className="studio-control-bg flex items-center justify-between gap-3 rounded-2xl border border-white/10 px-3 py-2 text-xs">
                <span className="font-medium text-studio-text">Managed local engine</span>
                <code className="text-studio-muted">{endpoint || "http://localhost:7860"}</code>
              </div>
              {localStatus.configured && (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-2 text-xs font-medium text-studio-muted">
                    <StatusDot
                      tone={
                        localStatus.reachable
                          ? "success"
                          : localStatus.running
                            ? "warning"
                            : "idle"
                      }
                      pulse={!localStatus.reachable && localStatus.running}
                    />
                    Local server: {localStatus.reachable ? "running" : localStatus.running ? "starting…" : "stopped"}
                  </span>
                  <button type="button" disabled={endpointSaving || localStatus.reachable || localStatus.running} onClick={() => void startLocal()} className="studio-soft-chip-bg rounded-full border border-white/10 px-3 py-1 text-xs font-semibold text-studio-text disabled:opacity-45">Start</button>
                  <button type="button" disabled={endpointSaving || !(localStatus.running || localStatus.reachable)} onClick={() => void stopLocal()} className="studio-soft-chip-bg rounded-full border border-white/10 px-3 py-1 text-xs font-semibold text-studio-text disabled:opacity-45">Stop</button>
                </div>
              )}
              {localStatus.running && !localStatus.reachable && localStatus.progress && (
                <p className="truncate text-[11px] leading-4 text-studio-muted" title={localStatus.progress}>
                  {localStatus.progress}
                </p>
              )}
              {!localStatus.configured && localStatus.setupHint && (
                <pre className="studio-control-bg max-h-40 overflow-auto whitespace-pre-wrap rounded-2xl border border-amber-300/40 px-3 py-2 text-[11px] leading-4 text-studio-muted">
                  {localStatus.setupHint}
                </pre>
              )}
              {endpointNote && <p className="text-xs leading-5 text-studio-muted">{endpointNote}</p>}
              {startupLog && (
                <pre className="studio-control-bg max-h-40 overflow-auto whitespace-pre-wrap rounded-2xl border border-red-300/40 px-3 py-2 text-[11px] leading-4 text-studio-muted">
                  {startupLog}
                </pre>
              )}
            </section>

            <div className="flex gap-2">
              <button type="button" onClick={() => onVoiceModeChange("clone")} className={`flex-1 rounded-full border px-3 py-1.5 text-xs font-semibold ${voiceMode === "clone" ? "border-studio-accent bg-studio-accent/10 text-emerald-800" : "border-white/10 text-studio-muted"}`}>Clone a voice</button>
              <button type="button" onClick={() => onVoiceModeChange("design")} className={`flex-1 rounded-full border px-3 py-1.5 text-xs font-semibold ${voiceMode === "design" ? "border-studio-accent bg-studio-accent/10 text-emerald-800" : "border-white/10 text-studio-muted"}`}>Design a voice</button>
            </div>

            {voiceMode === "design" && (
              <div className="grid gap-4">
                <div>
                  <div className="flex items-center gap-2 text-sm font-semibold text-studio-text">
                    <Sparkles size={15} className="text-studio-accent" /> Burmese Voice Design
                  </div>
                  <p className="mt-1 text-xs leading-5 text-studio-muted">Pick a ready-to-use synthetic voice, then edit its description whenever you need a custom direction.</p>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  {BURMESE_VOICE_DESIGN_PRESETS.map((preset) => {
                    const selected = selectedVoiceDesignPresetId === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => onVoiceDesignPresetChange(preset.id)}
                        aria-pressed={selected}
                        className={`rounded-2xl border p-3 text-left transition ${
                          selected
                            ? "border-studio-accent bg-studio-accent/10 shadow-sm"
                            : "studio-soft-chip-bg border-white/10 hover:border-studio-accent/45"
                        }`}
                      >
                        <span className="flex items-start justify-between gap-2">
                          <span className="text-sm font-semibold text-studio-text">{preset.name}</span>
                          <span className="shrink-0 rounded-full border border-studio-accent/25 bg-studio-accent/10 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                            {preset.categoryLabel}
                          </span>
                        </span>
                        <span className="mt-1 block text-xs leading-5 text-studio-muted">{preset.description}</span>
                        <span className="mt-2 flex flex-wrap gap-1 text-[10px] font-semibold text-studio-muted">
                          <span className="rounded-full border border-white/10 px-2 py-0.5">{preset.tone}</span>
                          <span className="rounded-full border border-white/10 px-2 py-0.5">{preset.color}</span>
                          <span className="rounded-full border border-white/10 px-2 py-0.5">{preset.rhythm}</span>
                        </span>
                        <span className="mt-2 block text-[11px] font-semibold text-studio-accent">Production · {preset.inferenceTimesteps} steps</span>
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => onVoiceDesignPresetChange(undefined)}
                    aria-pressed={!selectedVoiceDesignPresetId}
                    className={`rounded-2xl border p-3 text-left transition ${
                      !selectedVoiceDesignPresetId
                        ? "border-studio-accent bg-studio-accent/10 shadow-sm"
                        : "studio-soft-chip-bg border-white/10 hover:border-studio-accent/45"
                    }`}
                  >
                  <span className="block text-sm font-semibold text-studio-text">Custom</span>
                    <span className="mt-1 block text-xs leading-5 text-studio-muted">Describe gender, age, pitch, vocal color, rhythm, articulation and performance.</span>
                  </button>
                </div>
                {selectedVoiceDesignPresetId && getVoiceDesignPreset(selectedVoiceDesignPresetId) && (
                  <p className="rounded-2xl border border-studio-accent/25 bg-studio-accent/5 px-3 py-2 text-xs leading-5 text-studio-muted">
                    This preset creates a new synthetic voice. It does not copy any saved profile or person.
                  </p>
                )}
                <label className="grid gap-2 text-sm font-medium text-studio-muted">
                  Voice description
                  <textarea
                    value={voiceDescription}
                    onChange={(event) => {
                      onVoiceDescriptionChange(event.target.value);
                      onVoiceDesignPresetChange(undefined);
                    }}
                    maxLength={MAX_VOICE_DESCRIPTION_CHARACTERS}
                    placeholder="A Burmese woman in her early thirties. Medium-low pitch, warm velvety color, measured rhythm, precise articulation, restrained emotional delivery…"
                    className="studio-control-bg min-h-28 rounded-2xl border border-white/10 px-3 py-3 text-studio-text outline-none focus:border-studio-accent"
                  />
                  <span className="flex justify-between gap-3 text-xs font-normal text-studio-muted">
                    <span>No reference needed. This description is the complete identity and delivery instruction sent to Voice Design.</span>
                    <span className="shrink-0 tabular-nums">{voiceDescription.length}/{MAX_VOICE_DESCRIPTION_CHARACTERS}</span>
                  </span>
                </label>
              </div>
            )}

            {voiceMode === "clone" && (<>
            <label className="grid gap-2 text-sm font-medium text-studio-muted">
              Saved voice profile
              <select value={selectedProfileId || ""} onChange={(event) => onProfileSelect(event.target.value)} className="studio-control-bg rounded-2xl border border-white/10 px-3 py-3 text-studio-text outline-none focus:border-studio-accent">
                <option value="">Use a new upload</option>
                {profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name}</option>)}
              </select>
            </label>

            <label className="grid gap-2 text-sm font-medium text-studio-muted">
              <span className="inline-flex items-center gap-2"><UploadCloud size={15} /> Reference audio</span>
              <input
                type="file"
                accept="audio/*"
                onChange={(event) => onReferenceAudioChange(event.target.files?.[0] || null)}
                className="studio-control-bg block w-full rounded-2xl border border-white/10 px-3 py-3 text-sm text-studio-text file:mr-3 file:rounded-xl file:border-0 file:bg-studio-accent file:px-3 file:py-2 file:text-sm file:font-semibold file:text-slate-950"
              />
            </label>
            <p className={referenceAudioError ? "text-sm text-red-600" : "text-sm text-studio-muted"}>
              {referenceAudioError ||
                (referenceAudio
                  ? `${referenceAudio.filename} (${Math.ceil(referenceAudio.size / 1024)} KB${referenceAudio.durationSeconds ? `, ${referenceAudio.durationSeconds.toFixed(1)}s` : ""
                  })`
                  : selectedProfileId
                    ? "Saved local voice profile selected."
                    : "Upload a clean voice reference for VoxCPM2 cloning.")}
            </p>

            {(referenceAudio || selectedProfileId) && (
              <div className="grid gap-2">
                <span className="text-xs font-medium text-studio-muted">Listen back before generating</span>
                <audio
                  controls
                  preload="metadata"
                  className="w-full"
                  src={referenceAudio ? referenceAudio.dataUrl : `/api/voice-profiles/${encodeURIComponent(selectedProfileId!)}/audio`}
                />
              </div>
            )}

            {(referenceAudio || selectedProfileId) && (
              <div className="grid gap-2">
                <div className="flex items-center justify-between gap-3 text-sm">
                  <span className="inline-flex items-center gap-2 font-medium text-studio-muted"><Gauge size={15} /> Reference quality</span>
                  <span className="font-semibold text-studio-text">{referenceQualityReport?.score ?? referenceAssessment.score}/100</span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-studio-border">
                  <div className="h-full rounded-full bg-studio-accent" style={{ width: `${referenceQualityReport?.score ?? referenceAssessment.score}%` }} />
                </div>
                <p className="text-xs text-studio-muted">
                  {referenceQualityReport ? `${referenceQualityReport.status.toUpperCase()} · ${referenceQualityReport.issues.join(" ") || "Clean reference audio."}` : referenceAssessment.message}
                </p>
              </div>
            )}

            {referenceAudio && !selectedProfileId && (
              <div className="grid gap-2">
                <input value={profileName} onChange={(event) => setProfileName(event.target.value)} placeholder="Optional local profile name" className="rounded-xl border border-studio-border bg-white/60 px-3 py-2 text-sm text-studio-text outline-none" />
                <label className="flex items-start gap-2 text-xs leading-5 text-studio-muted">
                  <input type="checkbox" checked={profileConsent} onChange={(event) => setProfileConsent(event.target.checked)} className="mt-1 h-4 w-4 accent-studio-accent" />
                  Save this consented voice sample and transcript on this device for repeated use.
                </label>
                <button type="button" disabled={!profileName.trim() || !profileConsent || referenceQualityReport?.status === "block"} onClick={() => onProfileSave(profileName, profileConsent)} className="inline-flex items-center justify-center gap-2 rounded-xl bg-studio-accent px-3 py-2 text-sm font-semibold text-white disabled:opacity-45">
                  <Save size={15} /> Save Local Profile
                </button>
              </div>
            )}
            {selectedProfileId && (
              <button type="button" onClick={onProfileDelete} className="inline-flex items-center justify-center gap-2 rounded-xl border border-red-300 px-3 py-2 text-sm font-semibold text-red-600">
                <Trash2 size={15} /> Delete Selected Profile
              </button>
            )}
            </>)}
          </div>
        )}

        {isCloneProvider && (
          <details className="border-t border-studio-border/40 pt-4">
            <summary className="cursor-pointer text-sm font-semibold text-studio-text">Advanced tuning</summary>
            <div className="mt-4 grid gap-4">
              {voiceMode === "clone" && (
                <label className="grid gap-2 text-sm font-medium text-studio-muted">
                  Reference transcript <span className="font-normal text-studio-muted">(optional)</span>
                  <textarea value={referenceText} onChange={(event) => onReferenceTextChange(event.target.value)} maxLength={2000} placeholder="Optional: what is spoken in the reference clip..." className="studio-control-bg min-h-20 rounded-2xl border border-white/10 px-3 py-3 text-studio-text outline-none focus:border-studio-accent" />
                  <span className="text-xs leading-5">Never spoken and never sent to the model. Thalika only uses it to measure the reference pace so a badly-paced take can be rejected before it is accepted. Cloning works exactly the same without it.</span>
                </label>
              )}

              <div className="grid gap-3 text-sm font-medium text-studio-muted">
                <span className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-2"><Wand2 size={15} /> Clone strength</span>
                  <span className="text-studio-text">{cloneStrength.toFixed(1)}</span>
                </span>
                {/* The old "Clone mode" select only ever chose a default for this slider, and the studio
                    always sent the slider's value, so it changed nothing but the random seed. It is
                    now what it really was: a set of starting points for Clone strength. */}
                <div className="grid grid-cols-3 gap-2">
                  {CLONE_STRENGTH_PRESETS.map((preset) => {
                    const active = Math.abs(cloneStrength - preset.value) < 0.05;
                    return (
                      <button
                        key={preset.value}
                        type="button"
                        onClick={() => onCloneStrengthChange(preset.value)}
                        aria-pressed={active}
                        title={preset.hint}
                        className={`rounded-2xl border px-2 py-2 text-left text-xs transition ${
                          active ? "border-studio-accent bg-studio-accent/10" : "studio-soft-chip-bg border-white/10 hover:border-studio-accent/45"
                        }`}
                      >
                        <span className="block font-semibold text-studio-text">{preset.label}</span>
                        <span className="block text-[11px] font-normal text-studio-muted">{preset.value.toFixed(1)} · {preset.short}</span>
                      </button>
                    );
                  })}
                </div>
                <input
                  type="range"
                  min="1"
                  max="3"
                  step="0.1"
                  value={cloneStrength}
                  onChange={(event) => onCloneStrengthChange(Number(event.target.value))}
                  aria-label="Clone strength"
                  className="accent-studio-accent"
                />
                <span className="text-xs font-normal text-studio-muted">
                  How strictly the voice follows the reference. Lower sounds freer and more expressive; higher
                  stays closer to the reference and steadier across segments, but can turn stiff above 2.5.
                </span>
              </div>

              <label className="grid gap-3 text-sm font-medium text-studio-muted">
                <span className="flex justify-between">
                  Quality steps <span className="text-studio-text">{inferenceTimesteps}</span>
                </span>
                <input
                  type="range"
                  min="4"
                  max="30"
                  step="1"
                  value={inferenceTimesteps}
                  onChange={(event) => onInferenceTimestepsChange(Number(event.target.value))}
                  className="accent-studio-accent"
                />
                <span className="text-xs font-normal text-studio-muted">Higher = better quality, slower. Thalika locks one voice seed across every chunk automatically.</span>
              </label>

              <div className="grid gap-3 text-sm text-studio-muted">
                <label className="flex items-center justify-between gap-3 px-1 py-1.5">
                  <span>Reference denoise</span>
                  <input
                    type="checkbox"
                    checked={denoiseReference}
                    onChange={(event) => onDenoiseReferenceChange(event.target.checked)}
                    className="h-4 w-4 accent-studio-accent"
                  />
                </label>
                <label className={`grid gap-1 px-1 py-1.5 ${modelNormalizerApplies ? "" : "opacity-60"}`}>
                  <span className="flex items-center justify-between gap-3">
                    <span>Read numbers &amp; symbols (English / Chinese)</span>
                    <input
                      type="checkbox"
                      checked={normalizeText && modelNormalizerApplies}
                      disabled={!modelNormalizerApplies}
                      onChange={(event) => onNormalizeTextChange(event.target.checked)}
                      className="h-4 w-4 accent-studio-accent disabled:cursor-not-allowed"
                    />
                  </span>
                  <span className="text-xs leading-5">
                    {modelNormalizerApplies
                      ? "VoxCPM spells out numbers, dates and symbols (25% becomes \"twenty five percent\")."
                      : "Not used for this script. VoxCPM's reader only knows English and Chinese and would read these numbers in English; Burmese numbers are spelled out in the Burmese Pronunciation Preview instead."}
                  </span>
                </label>
                <label className="grid gap-3 text-sm font-medium text-studio-muted px-1 py-1.5">
                  <span className="flex justify-between">
                    Speed <span className="text-studio-text">{speed.toFixed(1)}x</span>
                  </span>
                  <input
                    type="range"
                    min="0.8"
                    max="1.2"
                    step="0.1"
                    value={speed}
                    disabled={voiceMode === "clone"}
                    onChange={(event) => onSpeedChange(Number(event.target.value))}
                    className="accent-studio-accent disabled:cursor-not-allowed disabled:opacity-40"
                  />
                  <span className="text-xs leading-5">
                    {voiceMode === "clone"
                      ? "Strict clone follows the reference pace. No spoken pace instruction is injected."
                      : "Voice Design follows the pace described in the voice prompt."}
                  </span>
                </label>
              </div>
            </div>
          </details>
        )}



      </div>

      <button type="button" onClick={() => setLexiconOpen(true)} className="studio-soft-chip-bg mt-4 inline-flex items-center gap-2 rounded-full border border-white/10 px-3 py-2 text-xs font-semibold text-studio-text">
        <Settings size={14} /> Burmese Pronunciation Lexicon
      </button>

      {lexiconOpen && (
        <div
          className="fixed inset-0 z-50 grid place-items-center bg-slate-950/30 px-4 backdrop-blur-sm"
          onClick={(event) => {
            if (event.target === event.currentTarget) setLexiconOpen(false);
          }}
        >
          <section role="dialog" aria-modal="true" aria-label="Burmese Pronunciation Lexicon" className="studio-card-bg max-h-[85vh] w-full max-w-2xl overflow-auto rounded-[2rem] border border-white/10 p-5 shadow-2xl">
            <div className="mb-4 flex items-start justify-between gap-3">
              <div><h2 className="text-lg font-semibold text-studio-text">Burmese Pronunciation Lexicon</h2><p className="text-sm text-studio-muted">Local replacements for names, brands, and loanwords.</p></div>
              <button type="button" onClick={() => setLexiconOpen(false)} aria-label="Close lexicon" className="grid h-9 w-9 place-items-center rounded-xl border border-white/10 text-studio-muted"><X size={16} /></button>
            </div>
            <div className="grid gap-2">
              {lexiconEntries.map((entry, index) => (
                <div key={`${entry.source}-${index}`} className="studio-control-bg grid gap-2 rounded-2xl border border-white/10 p-3 sm:grid-cols-[1fr_1fr_1fr_auto]">
                  <input value={entry.source} onChange={(event) => setLexiconEntries((items) => items.map((item, itemIndex) => itemIndex === index ? { ...item, source: event.target.value } : item))} placeholder="Source" className="rounded-xl border border-studio-border px-2 py-2 text-sm" />
                  <input value={entry.spoken} onChange={(event) => setLexiconEntries((items) => items.map((item, itemIndex) => itemIndex === index ? { ...item, spoken: event.target.value } : item))} placeholder="Spoken form" className="rounded-xl border border-studio-border px-2 py-2 text-sm" />
                  <input value={entry.note || ""} onChange={(event) => setLexiconEntries((items) => items.map((item, itemIndex) => itemIndex === index ? { ...item, note: event.target.value } : item))} placeholder="Note" className="rounded-xl border border-studio-border px-2 py-2 text-sm" />
                  <button type="button" onClick={() => setLexiconEntries((items) => items.filter((_, itemIndex) => itemIndex !== index))} aria-label="Delete lexicon entry" className="grid h-9 w-9 place-items-center rounded-xl border border-red-200 text-red-600"><Trash2 size={15} /></button>
                </div>
              ))}
            </div>
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
              <button type="button" onClick={() => setLexiconEntries((items) => [...items, { source: "", spoken: "", note: "" }])} className="inline-flex items-center gap-2 rounded-xl border border-studio-border px-3 py-2 text-sm font-semibold text-studio-text"><Plus size={15} /> Add Entry</button>
              <button type="button" onClick={() => void saveLexicon()} className="inline-flex items-center gap-2 rounded-xl bg-studio-accent px-4 py-2 text-sm font-semibold text-white"><Save size={15} /> Save Lexicon</button>
            </div>
            {lexiconError && <p className="mt-3 text-sm text-red-600">{lexiconError}</p>}
          </section>
        </div>
      )}
    </section>
  );
}
