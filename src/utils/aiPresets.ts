import type { AiModelProfileView, AiProviderKind, UpsertAiProfileInput } from "../types/ipc";

export interface AiProviderPreset {
  id: string;
  /** Label shown in the preset dropdown. */
  label: string;
  provider: AiProviderKind;
  baseUrl: string;
  model: string;
  /** Local runtimes accept an empty key, so `Save Profile` must not block on it. */
  apiKeyOptional: boolean;
}

/**
 * Vendor presets prefill the profile form. They cover the three wire protocols
 * the backend speaks, so a user configuring a compatible proxy can start from
 * `custom` and keep the OpenAI protocol.
 */
export const AI_PROVIDER_PRESETS: readonly AiProviderPreset[] = [
  { id: "openai", label: "OpenAI", provider: "openaiCompatible", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", apiKeyOptional: false },
  { id: "anthropic", label: "Anthropic", provider: "anthropic", baseUrl: "https://api.anthropic.com", model: "claude-sonnet-4-5", apiKeyOptional: false },
  { id: "gemini", label: "Google Gemini", provider: "gemini", baseUrl: "https://generativelanguage.googleapis.com", model: "gemini-2.0-flash", apiKeyOptional: false },
  { id: "deepseek", label: "DeepSeek", provider: "openaiCompatible", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", apiKeyOptional: false },
  { id: "openrouter", label: "OpenRouter", provider: "openaiCompatible", baseUrl: "https://openrouter.ai/api/v1", model: "anthropic/claude-sonnet-4.5", apiKeyOptional: false },
  { id: "ollama", label: "Ollama (Local)", provider: "openaiCompatible", baseUrl: "http://127.0.0.1:11434/v1", model: "qwen2.5-coder:7b", apiKeyOptional: true },
  { id: "custom", label: "Custom", provider: "openaiCompatible", baseUrl: "", model: "", apiKeyOptional: false },
];

export function presetById(id: string): AiProviderPreset | undefined {
  return AI_PROVIDER_PRESETS.find((preset) => preset.id === id);
}

/** Builds a fresh, unsaved profile input from a preset. */
export function buildProfileInputFromPreset(presetId: string, name?: string): UpsertAiProfileInput {
  const preset = presetById(presetId) ?? AI_PROVIDER_PRESETS[AI_PROVIDER_PRESETS.length - 1]!;
  return {
    id: null,
    name: name ?? preset.label,
    provider: preset.provider,
    baseUrl: preset.baseUrl,
    model: preset.model,
    apiKey: { mode: "keep" },
    temperature: null,
    maxTokens: null,
    timeoutSecs: null,
  };
}

/**
 * Returns the user-facing problem with a profile form, or `null` when it can be
 * saved. The message names the offending field so the form can show it inline.
 */
export function validateProfileInput(input: UpsertAiProfileInput): string | null {
  if (!input.name.trim()) return "Name is required";
  if (!input.model.trim()) return "Model is required";
  const baseUrl = input.baseUrl.trim();
  if (!baseUrl) return "Base URL is required";
  // Local runtimes are addressed over http, so only the shape is validated here.
  if (!/^https?:\/\/[^\s/]+/i.test(baseUrl)) return "Base URL must be a valid http(s) URL";
  return null;
}

/**
 * Resolves the profile a Commit / Review action should use, in the same order
 * as the Rust backend: explicit override, then the role's default, then the
 * first configured profile.
 */
export function resolveEffectiveProfile(
  profiles: readonly AiModelProfileView[],
  overrideId: string | null,
  defaultId: string | null,
): AiModelProfileView | null {
  if (overrideId) {
    const override = profiles.find((profile) => profile.id === overrideId);
    if (override) return override;
  }
  if (defaultId) {
    const fallback = profiles.find((profile) => profile.id === defaultId);
    if (fallback) return fallback;
  }
  return profiles[0] ?? null;
}

/** Short label for the compact toolbar buttons. */
export function profileLabel(profile: AiModelProfileView | null): string {
  if (!profile) return "";
  return profile.name.trim() || profile.model.trim() || profile.provider;
}
