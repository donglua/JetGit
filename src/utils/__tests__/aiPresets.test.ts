import { describe, expect, it } from "vitest";
import {
  AI_PROVIDER_PRESETS, buildProfileInputFromPreset, presetById, profileLabel, resolveEffectiveProfile, validateProfileInput,
} from "../aiPresets";
import type { AiModelProfileView } from "../../types/ipc";

const profile = (overrides: Partial<AiModelProfileView> & { id: string }): AiModelProfileView => ({
  name: "Model",
  provider: "openaiCompatible",
  baseUrl: "https://a.test/v1",
  model: "m1",
  hasApiKey: true,
  apiKeyPreview: "sk-···1234",
  temperature: null,
  maxTokens: null,
  timeoutSecs: null,
  ...overrides,
});

describe("aiPresets", () => {
  it("provides presets covering openai, anthropic, gemini, deepseek, openrouter, and ollama", () => {
    const ids = AI_PROVIDER_PRESETS.map((preset) => preset.id);
    expect(ids).toEqual(expect.arrayContaining(["openai", "anthropic", "gemini", "deepseek", "openrouter", "ollama", "custom"]));
  });

  it("covers all three wire protocols", () => {
    const providers = new Set(AI_PROVIDER_PRESETS.map((preset) => preset.provider));
    expect([...providers].sort()).toEqual(["anthropic", "gemini", "openaiCompatible"]);
  });

  it("allows empty api key for local ollama preset but requires baseUrl and model", () => {
    const ollama = buildProfileInputFromPreset("ollama");
    expect(validateProfileInput(ollama)).toBeNull();
    expect(validateProfileInput({ ...ollama, model: "  " })).toMatch(/model/i);
    expect(validateProfileInput({ ...ollama, baseUrl: "not-a-url" })).toMatch(/url/i);
    expect(validateProfileInput({ ...ollama, name: "" })).toMatch(/name/i);
  });

  it("resolves override -> role default -> first profile", () => {
    const profiles = [
      profile({ id: "p1", name: "Fast", model: "m1" }),
      profile({ id: "p2", name: "Smart", provider: "anthropic", model: "m2" }),
    ];
    expect(resolveEffectiveProfile(profiles, "p2", "p1")?.id).toBe("p2");
    expect(resolveEffectiveProfile(profiles, null, "p2")?.id).toBe("p2");
    expect(resolveEffectiveProfile(profiles, "missing", null)?.id).toBe("p1");
    expect(resolveEffectiveProfile(profiles, null, "missing")?.id).toBe("p1");
    expect(resolveEffectiveProfile([], null, null)).toBeNull();
  });

  it("falls back to the custom preset for an unknown id and keeps ids null when unsaved", () => {
    const fallback = buildProfileInputFromPreset("does-not-exist");
    expect(fallback.provider).toBe("openaiCompatible");
    expect(fallback.baseUrl).toBe("");
    expect(fallback.id).toBeNull();
    expect(presetById("deepseek")?.baseUrl).toContain("deepseek.com");
  });

  it("labels profiles by name, then model, then provider", () => {
    expect(profileLabel(profile({ id: "p1", name: "Fast" }))).toBe("Fast");
    expect(profileLabel(profile({ id: "p2", name: "  ", model: "m2" }))).toBe("m2");
    expect(profileLabel(profile({ id: "p3", name: "", model: "" }))).toBe("openaiCompatible");
    expect(profileLabel(null)).toBe("");
  });
});
