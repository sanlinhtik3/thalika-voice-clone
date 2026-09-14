import { detectScriptLanguage } from "./language-utils";
import type { GenerateVoiceRequest, ProviderCapability, ProviderPreflightResult, VoiceProvider } from "./types";

export const providerCapabilities: Record<VoiceProvider, ProviderCapability> = {
  voxcpm2: {
    provider: "voxcpm2",
    name: "VoxCPM2 Multilingual",
    inference: "local",
    cloneQuality: "production",
    privacy: "local",
    statusLabel: "local engine",
    // Every language on the VoxCPM2 model card (30), grouped by writing system - the model takes
    // no language tag, so the detector only has to recognise the script.
    supportedLanguages: ["my", "en", "zh", "ja", "ko", "ru", "el", "he", "ar", "hi", "th", "lo", "km", "mixed_supported"],
    supportedLanguageLabels: [
      "Burmese / Myanmar",
      "Chinese (and dialects)",
      "Japanese",
      "Korean",
      "English, Danish, Dutch, Finnish, French, German, Indonesian, Italian, Malay, Norwegian, Polish, Portuguese, Spanish, Swahili, Swedish, Tagalog, Turkish, Vietnamese",
      "Russian",
      "Greek",
      "Hebrew",
      "Arabic",
      "Hindi",
      "Thai",
      "Lao",
      "Khmer"
    ],
    requiresReferenceAudio: true,
    canCloneVoice: true,
    limitations: [
      "Direct VoxCPM2 engine access for supported multilingual scripts.",
      "Runs the OpenBMB VoxCPM2 model through Thalika's managed local server.",
      "Highest-fidelity cloning needs clean reference audio and stable Burmese text."
    ],
    recommendation: "This is the strongest current candidate for Burmese cloning. Send Burmese text and clean reference audio."
  }
};

export function preflightProvider(
  input: Pick<GenerateVoiceRequest, "provider" | "script" | "referenceAudio" | "voiceProfileId" | "referenceText" | "normalizationApproved" | "cloneMode" | "voiceDescription">
): ProviderPreflightResult {
  const capability = providerCapabilities[input.provider];
  const detectedLanguage = detectScriptLanguage(input.script);

  if (!input.script.trim()) {
    return {
      ok: false,
      severity: "blocked",
      detectedLanguage,
      message: "Paste a script to analyze language and provider fit.",
      nextStep: "Add the script first, then the studio will decide whether this provider can handle it."
    };
  }

  if (!capability) {
    return {
      ok: false,
      severity: "blocked",
      detectedLanguage,
      message: "Unknown provider.",
      nextStep: "Choose a configured provider."
    };
  }

  if (!capability.supportedLanguages.includes(detectedLanguage.code)) {
    return {
      ok: false,
      severity: "blocked",
      detectedLanguage,
      message: "This script language is not confidently supported by VoxCPM2.",
      nextStep: "Use Burmese or another VoxCPM2-supported language."
    };
  }

  if (!input.referenceAudio && !input.voiceProfileId && !input.voiceDescription?.trim()) {
    return {
      ok: false,
      severity: "blocked",
      detectedLanguage,
      message: "Clone a voice (reference clip) or design one (voice description).",
      nextStep: "Upload a reference, or switch to Design and describe the voice."
    };
  }

  // Burmese scripts run the production QA layer automatically: the normalized pronunciation
  // preview must be approved before generation. Other languages skip this gate.
  if (detectedLanguage.code === "my" && !input.normalizationApproved) {
    return {
      ok: false,
      severity: "blocked",
      detectedLanguage,
      message: "Review and approve the normalized Burmese script before generation.",
      nextStep: "Check the pronunciation preview and approve it."
    };
  }

  return {
    ok: true,
    severity: "info",
    detectedLanguage,
    message:
      detectedLanguage.code === "my"
        ? "Ready: Burmese pronunciation QA applied, cloning with the local VoxCPM2 engine."
        : "Ready to clone with the local VoxCPM2 engine.",
    nextStep: "",
    hideNextStep: true
  };
}
