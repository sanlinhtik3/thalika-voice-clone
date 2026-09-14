"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FileText, Sparkles, UploadCloud, WandSparkles } from "lucide-react";
import { AudioPreview } from "@/components/AudioPreview";
import { AudiobookProductionPanel } from "@/components/AudiobookProductionPanel";
import { GenerateButton } from "@/components/GenerateButton";
import { ScriptInput } from "@/components/ScriptInput";
import { StatusPanel, type StudioStatus } from "@/components/StatusPanel";
import { StudioPageShell } from "@/components/StudioPageShell";
import { VoiceSettings, type ProviderHealth } from "@/components/VoiceSettings";
import { NormalizationApprovalPanel } from "@/components/NormalizationApprovalPanel";
import { analyzeReferenceAudio, convertReferenceToWav, needsWavConversion } from "@/lib/browser-reference-audio";
import { detectScriptLanguage, modelTextNormalizerApplies } from "@/lib/language-utils";
import { preflightProvider } from "@/lib/provider-capabilities";
import { MAX_SCRIPT_CHARACTERS, REMOTE_TTS_CHUNK_POLICY } from "@/lib/script-limits";
import { countSpeechGraphemes } from "@/lib/script-chunker";
import { formatDurationEstimate } from "@/lib/format-duration";
import { getVoiceDesignPreset } from "@/lib/voice-design-presets";
import type {
  CloneMode,
  ProviderPreflightResult,
  BurmeseNormalizationResult,
  ReferenceAudioPayload,
  ReferenceQualityReport,
  ProductionMode,
  VoiceProfileSummary,
  VoiceProvider
} from "@/lib/types";

interface AudioResult {
  audioUrl: string;
  filename: string;
  provider: string;
  createdAt: string;
  flaggedSegments?: number;
}

interface VoiceOverDraft {
  title?: string;
  script?: string;
}

export default function Home() {
  const [title, setTitle] = useState("");
  const [script, setScript] = useState("");
  const [provider] = useState<VoiceProvider>("voxcpm2");
  const [productionMode, setProductionMode] = useState<ProductionMode>("voice_over");
  const [narrateChapterTitles, setNarrateChapterTitles] = useState(true);
  const [speed, setSpeed] = useState(1);
  // VoxCPM2's cfg_value sweet spot is ~2.0; higher over-adheres to the prompt and sounds more
  // robotic/over-articulated. Default to the model-recommended value; the slider still goes to 3.0.
  const [cloneStrength, setCloneStrength] = useState(2.0);
  // Clone mode is no longer a separate control - it only ever picked a default for Clone strength.
  // It is still recorded (job metadata, saved profiles) as a description of the strength in use.
  const cloneMode: CloneMode = cloneStrength >= 2.25 ? "high_fidelity" : "balanced";
  // Diffusion sampling steps (local server only): higher = better quality, slower. Model default 10.
  const [inferenceTimesteps, setInferenceTimesteps] = useState(10);
  // Clone (from a reference clip) vs Design (create a new voice from a text description, no reference).
  const [voiceMode, setVoiceMode] = useState<"clone" | "design">("clone");
  const [voiceDescription, setVoiceDescription] = useState("");
  const [selectedVoiceDesignPresetId, setSelectedVoiceDesignPresetId] = useState<string | undefined>();
  const [denoiseReference, setDenoiseReference] = useState(false);
  const [normalizeText, setNormalizeText] = useState(true);
  const [status, setStatus] = useState<StudioStatus>("idle");
  const [error, setError] = useState("");
  const [progress, setProgress] = useState<{ completed: number; total: number; message: string } | undefined>();
  // Measured wall-clock seconds per second of audio on THIS computer (from its generation log).
  const [realTimeFactor, setRealTimeFactor] = useState<number | null>(null);
  // First progress point observed for the running job; the ETA extrapolates from it.
  const paceAnchorRef = useRef<{ completed: number; at: number } | undefined>(undefined);
  const [etaSeconds, setEtaSeconds] = useState<number | undefined>();
  const [resumable, setResumable] = useState<{ jobId: string; completedChunks: number; totalChunks: number } | undefined>();
  const [resuming, setResuming] = useState(false);
  // followJob reads these through refs so its identity stays stable: it is a dependency of the
  // resume-on-mount effect, which would otherwise re-run (and refetch history) on every keystroke.
  const scriptRef = useRef(script);
  scriptRef.current = script;
  const realTimeFactorRef = useRef(realTimeFactor);
  realTimeFactorRef.current = realTimeFactor;
  const [audioResult, setAudioResult] = useState<AudioResult | undefined>();
  const [referenceAudio, setReferenceAudio] = useState<ReferenceAudioPayload | undefined>();
  const [referenceAudioError, setReferenceAudioError] = useState("");
  const [referenceText, setReferenceText] = useState("");
  const [referenceQualityReport, setReferenceQualityReport] = useState<ReferenceQualityReport | undefined>();
  const [profiles, setProfiles] = useState<VoiceProfileSummary[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState("");
  const [normalization, setNormalization] = useState<BurmeseNormalizationResult | undefined>();
  const [normalizationLoading, setNormalizationLoading] = useState(false);
  const [normalizationApproved, setNormalizationApproved] = useState(false);
  const [providerHealth, setProviderHealth] = useState<ProviderHealth | undefined>();
  const [providerHealthLoading, setProviderHealthLoading] = useState(false);
  const [draftReady, setDraftReady] = useState(false);
  const [activeJobId, setActiveJobId] = useState("");
  const [cancelling, setCancelling] = useState(false);
  const loadedDraftRef = useRef(false);
  const generationRequestInFlightRef = useRef(false);

  // Burmese scripts automatically get the production QA layer (pronunciation normalization +
  // approval gate). The trigger is the detected language, not a separate provider selection.
  const isBurmeseScript = useMemo(() => detectScriptLanguage(script).code === "my", [script]);

  useEffect(() => {
    async function loadDraft() {
      try {
        const response = await fetch("/api/drafts/voice-over", { cache: "no-store" });
        if (!response.ok) return;
        const data = (await response.json()) as { draft: VoiceOverDraft | null };
        if (!data.draft) return;
        if (data.draft.title) setTitle(data.draft.title);
        if (data.draft.script) setScript(data.draft.script);
        loadedDraftRef.current = true;
      } catch {
        // Draft transfer is optional; voice generation still works without it.
      } finally {
        setDraftReady(true);
      }
    }

    void loadDraft();
  }, []);

  const loadProfiles = useCallback(async () => {
    const response = await fetch("/api/voice-profiles", { cache: "no-store" });
    if (!response.ok) return;
    const data = (await response.json()) as { profiles: VoiceProfileSummary[] };
    setProfiles(data.profiles);
  }, []);

  useEffect(() => {
    void loadProfiles();
  }, [loadProfiles]);

  const refreshNormalization = useCallback(async () => {
    if (detectScriptLanguage(script).code !== "my" || script.trim().length < 10) {
      setNormalization(undefined);
      setNormalizationApproved(false);
      return;
    }
    setNormalizationLoading(true);
    setNormalizationApproved(false);
    try {
      const response = await fetch("/api/burmese/normalize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ script })
      });
      if (!response.ok) throw new Error("Could not prepare Burmese pronunciation preview.");
      setNormalization((await response.json()) as BurmeseNormalizationResult);
    } catch {
      setNormalization(undefined);
    } finally {
      setNormalizationLoading(false);
    }
  }, [script]);

  useEffect(() => {
    const timer = window.setTimeout(() => void refreshNormalization(), 450);
    return () => window.clearTimeout(timer);
  }, [refreshNormalization]);

  useEffect(() => {
    if (!draftReady) return;
    if (!script.trim()) {
      const timeout = window.setTimeout(() => {
        void fetch("/api/drafts/voice-over", { method: "DELETE" });
      }, 600);

      return () => window.clearTimeout(timeout);
    }
    if (script.trim().length < 10) return;

    const timeout = window.setTimeout(() => {
      void fetch("/api/drafts/voice-over", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title,
          script
        })
      });
      loadedDraftRef.current = false;
    }, loadedDraftRef.current ? 1200 : 600);

    return () => window.clearTimeout(timeout);
  }, [draftReady, script, title]);

  const refreshProviderHealth = useCallback(async () => {
    setProviderHealthLoading(true);
    try {
      const response = await fetch("/api/providers/voxcpm2/health", { cache: "no-store" });
      const data = (await response.json()) as ProviderHealth;
      setProviderHealth(data);
    } catch {
      setProviderHealth({
        ok: false,
        status: "unavailable",
        message: "Could not reach the local VoxCPM2 health route.",
        checkedAt: new Date().toISOString()
      });
    } finally {
      setProviderHealthLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshProviderHealth();
  }, [refreshProviderHealth]);

  const scriptError = useMemo(() => {
    const trimmed = script.trim();
    if (!trimmed) return "Script is required.";
    if (trimmed.length < 10) return "Script must be at least 10 characters.";
    if (trimmed.length > MAX_SCRIPT_CHARACTERS) return `Script must be ${MAX_SCRIPT_CHARACTERS.toLocaleString()} characters or fewer.`;
    return "";
  }, [script]);

  async function handleReferenceAudioChange(selected: File | null) {
    setSelectedProfileId("");
    setReferenceAudio(undefined);
    setReferenceQualityReport(undefined);
    setReferenceText("");
    setReferenceAudioError("");

    if (!selected) return;
    if (!selected.type.startsWith("audio/")) {
      setReferenceAudioError("Reference audio must be an audio file.");
      return;
    }
    if (selected.size > 10 * 1024 * 1024) {
      setReferenceAudioError("Reference audio must be 10MB or smaller.");
      return;
    }

    try {
      // M4A/WebM/Ogg/FLAC become WAV here, so the server can measure the reference on any platform.
      const file = needsWavConversion(selected) ? await convertReferenceToWav(selected) : selected;
      if (file.size > 10 * 1024 * 1024) {
        setReferenceAudioError("Reference audio is too long once decoded. Trim it to 6-30 seconds of clean speech.");
        return;
      }
      const report = await analyzeReferenceAudio(file);

      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error("Could not read reference audio."));
        reader.readAsDataURL(file);
      });
      setReferenceAudio({
        dataUrl,
        filename: file.name,
        mimeType: file.type,
        size: file.size,
        durationSeconds: report.durationSeconds
      });
      setReferenceQualityReport(report);
    } catch (caught) {
      setReferenceAudioError(caught instanceof Error ? caught.message : "Could not read reference audio.");
    }
  }

  function selectVoiceDesignPreset(id: string | undefined) {
    const preset = getVoiceDesignPreset(id);
    setSelectedVoiceDesignPresetId(preset?.id);
    if (!preset) return;
    setVoiceDescription(preset.prompt);
    setSpeed(preset.speed);
    setInferenceTimesteps(preset.inferenceTimesteps);
  }

  function selectProfile(id: string) {
    setSelectedProfileId(id);
    setReferenceAudio(undefined);
    setReferenceAudioError("");
    const profile = profiles.find((item) => item.id === id);
    setReferenceText(profile?.referenceText || "");
    setReferenceQualityReport(profile?.qualityReport);
    if (profile) {
      setCloneStrength(profile.preferredCloneStrength);
      setDenoiseReference(profile.preferredDenoiseReference);
      setNormalizeText(profile.preferredNormalizeText);
    }
  }

  async function saveProfile(name: string, consent: boolean) {
    if (!referenceAudio || !referenceQualityReport) return;
    const response = await fetch("/api/voice-profiles", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        consent,
        referenceAudio,
        referenceText,
        qualityReport: referenceQualityReport,
        preferredCloneMode: cloneMode,
        preferredCloneStrength: cloneStrength,
        preferredDenoiseReference: denoiseReference,
        preferredNormalizeText: normalizeText
      })
    });
    const data = await response.json();
    if (!response.ok) {
      setReferenceAudioError(data.error || "Could not save local voice profile.");
      return;
    }
    const profile = data.profile as VoiceProfileSummary;
    setProfiles((items) => [profile, ...items.filter((item) => item.id !== profile.id)]);
    setSelectedProfileId(profile.id);
    setReferenceAudio(undefined);
  }

  async function deleteProfile() {
    if (!selectedProfileId || !window.confirm("Delete this local voice profile and its saved reference audio?")) return;
    await fetch(`/api/voice-profiles/${encodeURIComponent(selectedProfileId)}`, { method: "DELETE" });
    setSelectedProfileId("");
    setReferenceText("");
    setReferenceQualityReport(undefined);
    await loadProfiles();
  }

  // Watches a background job to completion. Used both by generateAudio and, on mount, to re-attach
  // to a run that was already in flight — a reload used to leave the studio looking idle while the
  // job kept going with no way to see or stop it.
  const followJob = useCallback(
    async (jobId: string) => {
      setActiveJobId(jobId);
      setResumable(undefined);
      paceAnchorRef.current = undefined;
      setEtaSeconds(undefined);

      // No client-side deadline. A long script legitimately runs for hours (measured ~3x real time
      // on this class of machine), and the old 40-minute cutoff declared failure while the job was
      // still rendering. The job settles itself: provider timeouts fail a hung request, the server
      // marks a job whose process died as interrupted, and Stop is always available.
      for (;;) {
        // Rendering progress while the tab is hidden has no user value. Poll slowly in the
        // background, then return to responsive updates as soon as the user comes back.
        const pollDelayMs = document.visibilityState === "hidden" ? 8_000 : 1_300;
        await new Promise((resolve) => setTimeout(resolve, pollDelayMs));

        let job: {
          status?: string;
          completedChunks?: number;
          totalChunks?: number;
          progressMessage?: string;
          audioUrl?: string;
          audioFile?: string;
          provider?: string;
          createdAt?: string;
          error?: string;
          resumable?: { completedChunks: number; totalChunks: number } | null;
          flaggedSegments?: number;
        };
        try {
          const poll = await fetch(`/api/history/${jobId}`, { cache: "no-store" });
          if (!poll.ok) continue;
          job = await poll.json();
        } catch {
          continue; // transient network hiccup — keep polling
        }

        if (typeof job.totalChunks === "number" && job.totalChunks > 0) {
          const completed = job.completedChunks ?? 0;
          setProgress({ completed, total: job.totalChunks, message: job.progressMessage ?? "" });
          // ETA from the pace observed in this run once a segment has finished; until then, the
          // machine's measured real-time factor applied to the remaining share of the script.
          const now = Date.now();
          if (!paceAnchorRef.current || completed < paceAnchorRef.current.completed) {
            paceAnchorRef.current = { completed, at: now };
          }
          const anchor = paceAnchorRef.current;
          if (completed > anchor.completed) {
            const secondsPerSegment = (now - anchor.at) / 1000 / (completed - anchor.completed);
            setEtaSeconds(secondsPerSegment * (job.totalChunks - completed));
          } else if (realTimeFactorRef.current) {
            const audioSeconds = countSpeechGraphemes(scriptRef.current) / REMOTE_TTS_CHUNK_POLICY.estimatedSpeechGraphemesPerSecond;
            setEtaSeconds(audioSeconds * realTimeFactorRef.current * ((job.totalChunks - completed) / job.totalChunks));
          }
        }

        if (job.status === "completed" && job.audioUrl) {
          setAudioResult({
            audioUrl: job.audioUrl,
            filename: job.audioFile || "",
            provider: job.provider || provider,
            createdAt: job.createdAt || "",
            flaggedSegments: job.flaggedSegments || 0
          });
          setStatus("completed");
          setProgress(undefined);
          return;
        }
        if (job.status === "cancelled" || job.status === "failed") {
          if (job.resumable) setResumable({ jobId, ...job.resumable });
          setEtaSeconds(undefined);
        }
        if (job.status === "cancelled") {
          setStatus("cancelled");
          setError(job.error || "Cancelled.");
          return;
        }
        if (job.status === "failed") {
          throw new Error(job.error || "Generation failed");
        }
      }
    },
    [provider],
  );

  const refreshThroughput = useCallback(async () => {
    try {
      const response = await fetch("/api/providers/voxcpm2/throughput", { cache: "no-store" });
      const data = (await response.json()) as { realTimeFactor: number | null };
      setRealTimeFactor(data.realTimeFactor);
    } catch {
      // Estimates are optional; generation works without them.
    }
  }, []);

  useEffect(() => {
    void refreshThroughput();
  }, [refreshThroughput]);

  // Continues a stopped/failed job from its checkpoint; only the missing segments are rendered.
  async function resumeGeneration() {
    if (!resumable || generationRequestInFlightRef.current) return;
    generationRequestInFlightRef.current = true;
    setResuming(true);
    setError("");
    try {
      const response = await fetch(`/api/history/${resumable.jobId}/resume`, { method: "POST" });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "Could not resume this job");
      setStatus("generating");
      setResuming(false);
      await followJob(resumable.jobId);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not resume this job");
      setStatus("failed");
    } finally {
      setResuming(false);
      generationRequestInFlightRef.current = false;
      setActiveJobId("");
      setCancelling(false);
      void refreshThroughput();
    }
  }

  // Re-attach to a generation that survived a reload (the job runs server-side, not in this tab).
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch("/api/history", { cache: "no-store" });
        if (!response.ok) return;
        const data = (await response.json()) as { jobs?: Array<{ id: string; status: string }> };
        const running = data.jobs?.find((job) => job.status === "generating");
        if (!running || cancelled || generationRequestInFlightRef.current) return;
        generationRequestInFlightRef.current = true;
        setStatus("generating");
        try {
          await followJob(running.id);
        } catch (caught) {
          setError(caught instanceof Error ? caught.message : "Generation failed");
          setStatus("failed");
        } finally {
          generationRequestInFlightRef.current = false;
          setActiveJobId("");
        }
      } catch {
        // Nothing to resume; the studio just starts idle.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [followJob]);

  async function generateAudio() {
    if (generationRequestInFlightRef.current) return;
    const preflight = preflightProvider({
      provider,
      script,
      referenceAudio: voiceMode === "design" ? undefined : referenceAudio,
      voiceProfileId: voiceMode === "design" ? undefined : selectedProfileId || undefined,
      referenceText,
      normalizationApproved,
      cloneMode,
      voiceDescription: voiceMode === "design" ? voiceDescription : undefined
    });
    if (scriptError || !preflight.ok) {
      setError(preflight.message);
      setStatus("failed");
      return;
    }
    generationRequestInFlightRef.current = true;
    setStatus("saving");
    setError("");
    setAudioResult(undefined);
    setProgress(undefined);

    try {
      const response = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title,
          script,
          provider,
          format: "wav",
          speed,
          // VoxCPM2 has no dedicated emotion enum. Clone delivery comes from the reference;
          // Voice Design delivery comes from its description. Keep legacy job metadata stable.
          emotion: "neutral",
          cloneMode,
          cloneStrength,
          inferenceTimesteps,
          denoiseReference,
          normalizeText,
          referenceAudio: voiceMode === "design" ? undefined : referenceAudio,
          referenceText,
          voiceDescription: voiceMode === "design" ? voiceDescription : undefined,
          voiceProfileId: voiceMode === "design" ? undefined : selectedProfileId || undefined,
          referenceQualityReport,
          approvedNormalizedScript: normalization?.normalizedScript,
          lexiconRevision: normalization?.lexiconRevision,
          normalizationApproved,
          productionMode,
          narrateChapterTitles
        })
      });
      const data = await response.json();

      if (!response.ok || data.status === "failed" || !data.jobId) {
        throw new Error(data.message || data.error || "Generation failed");
      }

      // Generation runs in the background; poll the job for live progress and the final audio so a
      // long, multi-chunk script isn't tied to one long-lived request.
      setStatus("generating");
      await followJob(data.jobId as string);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Generation failed");
      setStatus("failed");
      setProgress(undefined);
    } finally {
      generationRequestInFlightRef.current = false;
      setActiveJobId("");
      setCancelling(false);
      void refreshThroughput();
    }
  }

  // Stops the background job server-side; the poll loop above then observes "cancelled" and exits.
  async function cancelGeneration() {
    if (!activeJobId || cancelling) return;
    setCancelling(true);
    try {
      await fetch(`/api/history/${activeJobId}/cancel`, { method: "POST" });
    } catch {
      setCancelling(false); // let the user try again; the poll loop is still running
    }
  }

  const isGenerating = status === "saving" || status === "generating";
  const scriptAudioSeconds = countSpeechGraphemes(script) / REMOTE_TTS_CHUNK_POLICY.estimatedSpeechGraphemesPerSecond;
  const isDesign = voiceMode === "design";
  const localEngineReady = providerHealth?.ok === true && providerHealth.backend === "local";
  const referenceRequirementError = isDesign
    ? voiceDescription.trim()
      ? ""
      : "Describe the voice to design (e.g. a calm young man, warm tone)."
    : referenceAudioError ||
      (!referenceAudio && !selectedProfileId
        ? "VoxCPM2 requires reference audio for voice cloning."
        : referenceAudio?.durationSeconds && referenceAudio.durationSeconds < 3
          ? "Reference audio is too short. Use at least 3 seconds, ideally 6-15 seconds."
          : referenceAudio?.durationSeconds && referenceAudio.durationSeconds > 50
            ? "Reference audio is too long for VoxCPM2. Trim it to 6-30 seconds of clean speech."
            : "");
  const generateDisabled =
    Boolean(scriptError) ||
    isGenerating ||
    !localEngineReady ||
    Boolean(referenceRequirementError) ||
    (isBurmeseScript && (referenceQualityReport?.status === "block" || !normalizationApproved));
  const activePreflight: ProviderPreflightResult = preflightProvider({
    provider,
    script,
    referenceAudio: isDesign ? undefined : referenceAudio,
    voiceProfileId: isDesign ? undefined : selectedProfileId || undefined,
    referenceText,
    normalizationApproved,
    cloneMode,
    voiceDescription: isDesign ? voiceDescription : undefined
  });
  const capabilityDisabled = !activePreflight.ok;
  const disabledReason =
    scriptError ||
    (!localEngineReady ? "Start the local VoxCPM2 engine before generating audio." : "") ||
    referenceRequirementError ||
    (referenceQualityReport?.status === "block" ? "Reference audio quality is blocked. Upload a cleaner voice sample." : "") ||
    (!activePreflight.ok ? activePreflight.message : "");

  const workflowSteps = [
    { label: "Script", helper: script.trim() ? "Ready" : "Paste text", icon: FileText, active: Boolean(script.trim()) },
    isDesign
      ? { label: "Voice", helper: voiceDescription.trim() ? "Ready" : "Describe it", icon: Sparkles, active: Boolean(voiceDescription.trim()) }
      : { label: "Voice", helper: referenceAudio || selectedProfileId ? "Ready" : "Add sample", icon: UploadCloud, active: Boolean(referenceAudio || selectedProfileId) },
    { label: "Generate", helper: status === "completed" ? "Done" : "Create audio", icon: WandSparkles, active: status === "completed" }
  ];
  const heroAside = (
    <div className="grid gap-3">
      <div className="studio-card-bg grid grid-cols-3 gap-2 rounded-[2.1rem] border border-white/10 p-2">
        {workflowSteps.map((step) => {
          const Icon = step.icon;
          return (
            <div
              key={step.label}
              className={`rounded-[1.25rem] px-3 py-3 ${
                step.active ? "bg-studio-accent text-slate-950" : "studio-soft-chip-bg text-studio-muted"
              }`}
            >
              <div className="flex items-center gap-2 text-sm font-semibold">
                <Icon size={16} />
                <span>{step.label}</span>
              </div>
              <p className={`mt-1 text-xs ${step.active ? "text-slate-800" : "text-studio-muted"}`}>{step.helper}</p>
            </div>
          );
        })}
      </div>
    </div>
  );

  return (
    <StudioPageShell
      activeTab="voiceover"
      badge="Local-first voice cloning"
      title="Voice Over"
      description="Paste Burmese script, add a clean voice reference, generate audio, then review everything locally."
      aside={heroAside}
    >
        <div className="mt-6 grid gap-5 lg:grid-cols-[minmax(0,1.35fr)_minmax(320px,0.65fr)]">
          <div className="grid gap-5">
            <ScriptInput
              title={title}
              script={script}
              error={scriptError}
              helperText={productionMode === "audiobook" ? "Use # or ## headings to create navigable audiobook chapters." : undefined}
              onTitleChange={setTitle}
              onScriptChange={setScript}
            />
            <AudiobookProductionPanel
              mode={productionMode}
              title={title}
              script={script}
              narrateChapterTitles={narrateChapterTitles}
              onModeChange={setProductionMode}
              onNarrateChapterTitlesChange={setNarrateChapterTitles}
            />
            {isBurmeseScript && (
              <NormalizationApprovalPanel result={normalization} loading={normalizationLoading} approved={normalizationApproved} onRefresh={() => void refreshNormalization()} onApprove={() => setNormalizationApproved(true)} />
            )}
          </div>

          <aside className="grid content-start gap-5">
            <VoiceSettings
              provider={provider}
              voiceMode={voiceMode}
              onVoiceModeChange={setVoiceMode}
              voiceDescription={voiceDescription}
              onVoiceDescriptionChange={setVoiceDescription}
              selectedVoiceDesignPresetId={selectedVoiceDesignPresetId}
              onVoiceDesignPresetChange={selectVoiceDesignPreset}
              speed={speed}
              cloneStrength={cloneStrength}
              modelNormalizerApplies={modelTextNormalizerApplies(script)}
              inferenceTimesteps={inferenceTimesteps}
              onInferenceTimestepsChange={setInferenceTimesteps}
              denoiseReference={denoiseReference}
              normalizeText={normalizeText}
              referenceAudio={referenceAudio}
              referenceText={referenceText}
              referenceQualityReport={referenceQualityReport}
              profiles={profiles}
              selectedProfileId={selectedProfileId}
              referenceAudioError={referenceRequirementError}
              providerHealth={providerHealth}
              providerHealthLoading={providerHealthLoading}
              onSpeedChange={setSpeed}
              onCloneStrengthChange={setCloneStrength}
              onDenoiseReferenceChange={setDenoiseReference}
              onNormalizeTextChange={setNormalizeText}
              onReferenceAudioChange={handleReferenceAudioChange}
              onReferenceTextChange={setReferenceText}
              onProfileSelect={selectProfile}
              onProfileSave={(name, consent) => void saveProfile(name, consent)}
              onProfileDelete={() => void deleteProfile()}
              onLexiconSaved={() => void refreshNormalization()}
              onRefreshProviderHealth={refreshProviderHealth}
            />
            <GenerateButton
              disabled={generateDisabled || capabilityDisabled}
              loading={isGenerating}
              disabledReason={disabledReason}
              label={productionMode === "audiobook" ? "Generate Audiobook" : "Generate Local Audio"}
              loadingLabel={productionMode === "audiobook" ? "Generating Audiobook..." : "Generating..."}
              onClick={generateAudio}
              onCancel={activeJobId ? () => void cancelGeneration() : undefined}
              cancelling={cancelling}
            />
            {!isGenerating && !scriptError && realTimeFactor && (
              <p className="-mt-3 px-2 text-xs text-studio-muted">
                {formatDurationEstimate(scriptAudioSeconds)} of audio · about {formatDurationEstimate(scriptAudioSeconds * realTimeFactor)} to render on this computer
              </p>
            )}
            <StatusPanel
              status={status}
              error={error}
              completedChunks={progress?.completed}
              totalChunks={progress?.total}
              progressMessage={progress?.message}
              etaSeconds={isGenerating ? etaSeconds : undefined}
              resumable={!isGenerating ? resumable : undefined}
              resuming={resuming}
              onResume={() => void resumeGeneration()}
            />
            <AudioPreview result={audioResult} />
          </aside>
        </div>
    </StudioPageShell>
  );
}
