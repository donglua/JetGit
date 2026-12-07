import { CheckCircle2, ChevronDown, LoaderCircle, Plus, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Badge, Button, Checkbox, fieldClassName, IconButton, Select } from "../../components/ui";
import { useAiStore } from "../../stores/aiStore";
import { confirmAction } from "../../stores/dialogStore";
import type {
  AiModelProfileView, AiPreferences, AiProviderKind, AiTestResult, CommitLanguage, UpsertAiProfileInput,
} from "../../types/ipc";
import { AI_PROVIDER_PRESETS, buildProfileInputFromPreset, presetById, validateProfileInput } from "../../utils/aiPresets";

const PROVIDER_LABEL: Record<AiProviderKind, string> = {
  openaiCompatible: "OpenAI Compatible",
  anthropic: "Anthropic",
  gemini: "Gemini",
};

const COMMIT_LANGUAGE_LABEL: Record<CommitLanguage, string> = {
  auto: "Auto (follow recent commits)",
  zh: "中文",
  en: "English",
};

interface FormState {
  id: string | null;
  name: string;
  provider: AiProviderKind;
  baseUrl: string;
  model: string;
  /** Empty means "keep the stored key"; `null` marks an explicit Clear. */
  apiKey: string;
  clearApiKey: boolean;
  temperature: string;
  maxTokens: string;
  timeoutSecs: string;
}

/**
 * Returns a writer that applies a preference patch after a pause in typing. The
 * pending patch is merged so two quick edits to different fields both survive,
 * and it flushes on unmount so a value is never lost by closing Settings.
 */
function useDebouncedPreferenceWriter() {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<Partial<AiPreferences>>({});
  useEffect(() => () => {
    if (timer.current !== null) clearTimeout(timer.current);
    const patch = pending.current;
    pending.current = {};
    const preferences = useAiStore.getState().config?.preferences;
    if (Object.keys(patch).length > 0 && preferences) {
      void useAiStore.getState().updatePreferences({ ...preferences, ...patch });
    }
  }, []);
  const write = (next: Partial<AiPreferences>) => {
    pending.current = { ...pending.current, ...next };
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      const patch = pending.current;
      pending.current = {};
      const preferences = useAiStore.getState().config?.preferences;
      if (preferences) void useAiStore.getState().updatePreferences({ ...preferences, ...patch });
    }, 400);
  };
  const isPending = (key: keyof AiPreferences) => key in pending.current;
  return { write, isPending };
}

function toForm(profile: AiModelProfileView | null): FormState {
  return {
    id: profile?.id ?? null,
    name: profile?.name ?? "",
    provider: profile?.provider ?? "openaiCompatible",
    baseUrl: profile?.baseUrl ?? "",
    model: profile?.model ?? "",
    apiKey: "",
    clearApiKey: false,
    temperature: profile?.temperature != null ? String(profile.temperature) : "",
    maxTokens: profile?.maxTokens != null ? String(profile.maxTokens) : "",
    timeoutSecs: profile?.timeoutSecs != null ? String(profile.timeoutSecs) : "",
  };
}

/**
 * `maxTokens` is a Rust `u32` and `timeoutSecs` a `u64`, so a fractional or
 * negative value must not be sent — serde would reject it with an opaque error.
 */
const integerOrNull = (value: string): number | null => {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
};

const numberOrNull = (value: string): number | null => {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
};

/** Fields are free text, so an unusable value is reported instead of silently dropped. */
const invalidInteger = (value: string, whole = false): boolean => {
  const trimmed = value.trim();
  if (!trimmed) return false;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) return true;
  return whole && !Number.isInteger(parsed);
};

function toInput(form: FormState): UpsertAiProfileInput {
  return {
    id: form.id,
    name: form.name.trim(),
    provider: form.provider,
    baseUrl: form.baseUrl.trim(),
    model: form.model.trim(),
    apiKey: form.clearApiKey
      ? { mode: "clear" }
      : form.apiKey.trim()
        ? { mode: "set", value: form.apiKey.trim() }
        : { mode: "keep" },
    temperature: numberOrNull(form.temperature),
    maxTokens: integerOrNull(form.maxTokens),
    timeoutSecs: integerOrNull(form.timeoutSecs),
  };
}

export default function AiSettingsSection() {
  const config = useAiStore((state) => state.config);
  const profiles = config?.profiles ?? [];
  const preferences = config?.preferences;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(() => toForm(null));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<AiTestResult | null>(null);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [modelOptions, setModelOptions] = useState<string[]>([]);
  const [modelError, setModelError] = useState<string | null>(null);
  const [activePresetId, setActivePresetId] = useState<string | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [commitInstructions, setCommitInstructions] = useState(() => preferences?.customCommitInstructions ?? "");
  const [reviewInstructions, setReviewInstructions] = useState(() => preferences?.customReviewInstructions ?? "");
  // Free-text fields save on a short delay: each save rewrites the config file
  // and every window, so one write per keystroke is wasteful.
  const { write: updatePreferencesDebounced, isPending: isPreferencePending } = useDebouncedPreferenceWriter();

  // Reload the form only when the selection changes. `profiles` is a fresh array
  // after every preference save, and depending on it would wipe a half-typed API
  // key whenever the user toggled an unrelated option.
  useEffect(() => {
    const selected = profiles.find((profile) => profile.id === selectedId) ?? null;
    setForm(toForm(selected));
    setActivePresetId(null);
    setTestResult(null);
    setModelOptions([]);
    setModelError(null);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- see comment above
  }, [selectedId]);

  useEffect(() => {
    if (!preferences || isPreferencePending("customCommitInstructions")) return;
    setCommitInstructions(preferences.customCommitInstructions);
  }, [preferences, isPreferencePending]);

  useEffect(() => {
    if (!preferences || isPreferencePending("customReviewInstructions")) return;
    setReviewInstructions(preferences.customReviewInstructions);
  }, [preferences, isPreferencePending]);

  if (!preferences) return <p className="text-ui text-muted">Loading AI configuration…</p>;

  const patch = (next: Partial<FormState>) => setForm((current) => ({ ...current, ...next }));
  const updatePreferences = (next: Partial<AiPreferences>) =>
    void useAiStore.getState().updatePreferences({ ...preferences, ...next });

  const startNew = (presetId: string | null) => {
    if (!presetId) {
      setSelectedId(null);
      setActivePresetId(null);
      setForm(toForm(null));
      setTestResult(null);
      setModelOptions([]);
      setModelError(null);
      setError(null);
      return;
    }
    const input = buildProfileInputFromPreset(presetId);
    setSelectedId(null);
    setActivePresetId(presetId);
    setForm({ ...toForm(null), ...input, apiKey: "", clearApiKey: false, temperature: "", maxTokens: "", timeoutSecs: "" });
    setTestResult(null);
    setModelOptions([]);
    setModelError(null);
    setError(null);
  };

  const save = async () => {
    const input = toInput(form);
    const problem = validateProfileInput(input);
    if (problem) { setError(problem); return; }
    if (invalidInteger(form.maxTokens, true)) { setError("Max Tokens must be a whole number"); return; }
    if (invalidInteger(form.timeoutSecs, true)) { setError("Timeout must be a whole number of seconds"); return; }
    if (invalidInteger(form.temperature)) { setError("Temperature must be a number of 0 or greater"); return; }
    setSaving(true);
    setError(null);
    try {
      const ok = await useAiStore.getState().upsertProfile(input);
      if (ok) {
        // Selecting the saved profile keeps the form in sync with the new key state.
        const saved = useAiStore.getState().config?.profiles.find((profile) =>
          input.id ? profile.id === input.id : profile.name === input.name && profile.model === input.model);
        setSelectedId(saved?.id ?? null);
        setForm((current) => ({ ...current, apiKey: "", clearApiKey: false }));
      }
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!form.id) return;
    const profile = profiles.find((entry) => entry.id === form.id);
    const ok = await confirmAction({
      title: "Delete model profile?",
      message: `${profile?.name ?? "This profile"} will be removed from this machine. Stored API keys for it are deleted.`,
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    await useAiStore.getState().deleteProfile(form.id);
    setSelectedId(null);
  };

  const test = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const result = await useAiStore.getState().testProfile(toInput(form));
      setTestResult(result);
    } finally {
      setTesting(false);
    }
  };

  const fetchModels = async () => {
    setFetchingModels(true);
    setModelError(null);
    try {
      const result = await useAiStore.getState().listModels(toInput(form));
      setModelOptions(result.models);
      if (result.error) setModelError(`${result.error} — type the model id instead.`);
    } finally {
      setFetchingModels(false);
    }
  };

  const selectedProfile = profiles.find((profile) => profile.id === form.id) ?? null;
  const presetLabel = activePresetId ? presetById(activePresetId)?.label : undefined;

  return <div className="space-y-4">
    <section className="space-y-3 rounded-lg border border-line bg-panel p-3.5">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">Model Profiles</h3>
        <div className="ml-auto flex items-center gap-1.5">
          <Select aria-label="Add from preset" value="" onChange={(event) => { if (event.target.value) startNew(event.target.value); }} className="w-36">
            <option value="">Add from preset…</option>
            {AI_PROVIDER_PRESETS.map((preset) => <option key={preset.id} value={preset.id}>{preset.label}</option>)}
          </Select>
          <Button variant="primary" size="sm" onClick={() => startNew(null)}><Plus size={12} />Add Model</Button>
        </div>
      </div>

      {profiles.length === 0
        ? <p className="text-[13px] leading-5 text-muted">No model configured yet. Pick a preset to prefill the form, then paste an API key.</p>
        : <div className="space-y-1">
          {profiles.map((profile) => {
            const active = profile.id === form.id;
            return <button
              key={profile.id}
              type="button"
              onClick={() => setSelectedId(profile.id)}
              aria-pressed={active}
              className={`flex w-full items-center gap-2 rounded-md border px-2.5 py-1.5 text-left transition-colors duration-150 ${
                active ? "border-accent/40 bg-accent/10" : "border-line bg-transparent hover:bg-hover"
              }`}
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-ui font-medium text-primary">{profile.name}</span>
                  {preferences.defaultCommitProfileId === profile.id && <Badge tone="accent">Commit</Badge>}
                  {preferences.defaultReviewProfileId === profile.id && <Badge tone="accent">Review</Badge>}
                </div>
                <div className="truncate text-[11px] text-muted">
                  {PROVIDER_LABEL[profile.provider]} · {profile.model}
                </div>
              </div>
              <span className="shrink-0 text-[11px] text-muted">
                {profile.hasApiKey ? `Key set (${profile.apiKeyPreview ?? "•••"})` : "No key"}
              </span>
            </button>;
          })}
        </div>}

      <div className="space-y-2 border-t border-line pt-3">
        <div className="text-[11px] font-medium uppercase tracking-wide text-muted">
          {form.id ? "Edit profile" : "New profile"}{presetLabel && !form.id ? ` (${presetLabel} preset)` : ""}
        </div>

        <label className="block">
          <span className="text-ui text-secondary">Name</span>
          <input value={form.name} onChange={(event) => patch({ name: event.target.value })} placeholder="My GPT-4o" className={`mt-1 min-h-8 px-2.5 py-1 ${fieldClassName}`} />
        </label>

        <div className="grid grid-cols-2 gap-2">
          <label className="block min-w-0">
            <span className="text-ui text-secondary">Provider</span>
            <Select aria-label="Provider" value={form.provider} onChange={(event) => patch({ provider: event.target.value as AiProviderKind })} className="mt-1 w-full">
              {(Object.keys(PROVIDER_LABEL) as AiProviderKind[]).map((kind) => <option key={kind} value={kind}>{PROVIDER_LABEL[kind]}</option>)}
            </Select>
          </label>
          <label className="block min-w-0">
            <span className="text-ui text-secondary">Timeout (s)</span>
            <input value={form.timeoutSecs} onChange={(event) => patch({ timeoutSecs: event.target.value })} inputMode="numeric" placeholder="60" className={`mt-1 min-h-8 px-2.5 py-1 font-mono text-xs ${fieldClassName}`} />
          </label>
        </div>

        <label className="block">
          <span className="text-ui text-secondary">Base URL</span>
          <input value={form.baseUrl} onChange={(event) => patch({ baseUrl: event.target.value })} placeholder="https://api.openai.com/v1" className={`mt-1 min-h-8 px-2.5 py-1 font-mono text-xs ${fieldClassName}`} />
        </label>

        <label className="block">
          <span className="text-ui text-secondary">API Key</span>
          <div className="mt-1 flex gap-2">
            <input
              type="password"
              value={form.apiKey}
              onChange={(event) => patch({ apiKey: event.target.value, clearApiKey: false })}
              placeholder={form.id ? "Leave empty to keep existing key" : "sk-…"}
              autoComplete="off"
              className={`min-h-8 flex-1 px-2.5 py-1 font-mono text-xs ${fieldClassName}`}
            />
            {form.id && <Button
              variant="secondary"
              size="sm"
              className="min-h-8"
              onClick={() => patch({ apiKey: "", clearApiKey: !form.clearApiKey })}
            >{form.clearApiKey ? "Keep Key" : "Clear Key"}</Button>}
          </div>
          {selectedProfile?.hasApiKey && !form.clearApiKey && <span className="mt-1 block text-[11px] text-muted">Stored: {selectedProfile.apiKeyPreview}</span>}
          {form.clearApiKey && <span className="mt-1 block text-[11px] text-warning">The stored key will be deleted when you save.</span>}
        </label>

        <label className="block">
          <span className="text-ui text-secondary">Model</span>
          <div className="mt-1 flex gap-2">
            <input value={form.model} onChange={(event) => patch({ model: event.target.value })} placeholder="gpt-4o-mini" list="ai-model-options" className={`min-h-8 flex-1 px-2.5 py-1 font-mono text-xs ${fieldClassName}`} />
            <Button variant="secondary" size="sm" className="min-h-8" disabled={fetchingModels} onClick={() => void fetchModels()}>
              {fetchingModels ? <LoaderCircle size={12} className="animate-spin" /> : null}Fetch Models
            </Button>
          </div>
          {modelOptions.length > 0 && <datalist id="ai-model-options">
            {modelOptions.map((option) => <option key={option} value={option} />)}
          </datalist>}
          {modelError && <span className="mt-1 block text-xs text-warning">{modelError}</span>}
        </label>

        <button
          type="button"
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen(!advancedOpen)}
          className="flex items-center gap-1 text-[11px] font-medium text-muted transition-colors duration-150 hover:text-secondary"
        >
          <ChevronDown size={11} className={`transition-transform duration-150 ${advancedOpen ? "rotate-180" : ""}`} />Advanced
        </button>
        {advancedOpen && <div className="grid grid-cols-2 gap-2">
          <label className="block min-w-0">
            <span className="text-ui text-secondary">Temperature</span>
            <input value={form.temperature} onChange={(event) => patch({ temperature: event.target.value })} inputMode="decimal" placeholder="default" className={`mt-1 min-h-8 px-2.5 py-1 font-mono text-xs ${fieldClassName}`} />
          </label>
          <label className="block min-w-0">
            <span className="text-ui text-secondary">Max Tokens</span>
            <input value={form.maxTokens} onChange={(event) => patch({ maxTokens: event.target.value })} inputMode="numeric" placeholder="default" className={`mt-1 min-h-8 px-2.5 py-1 font-mono text-xs ${fieldClassName}`} />
          </label>
        </div>}

        {error && <div className="text-xs text-danger">{error}</div>}
        {testResult && <div className={`flex items-center gap-1.5 text-xs ${testResult.ok ? "text-success" : "text-danger"}`}>
          <CheckCircle2 size={12} /><span>{testResult.ok ? `Connected · ${testResult.latencyMs} ms · ${testResult.model}` : testResult.message}</span>
        </div>}

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button variant="secondary" size="sm" disabled={testing} onClick={() => void test()}>
            {testing ? <LoaderCircle size={12} className="animate-spin" /> : null}Test Connection
          </Button>
          <Button variant="primary" size="sm" disabled={saving} onClick={() => void save()}>{saving ? "Saving…" : "Save Profile"}</Button>
          {form.id && <IconButton label="Delete profile" size="sm" onClick={() => void remove()} className="ml-auto text-danger"><Trash2 size={13} /></IconButton>}
        </div>
      </div>
    </section>

    <section className="space-y-3 rounded-lg border border-line bg-panel p-3.5">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">Default Models</h3>
      {profiles.length === 0
        ? <p className="text-[13px] text-muted">Add a model profile first.</p>
        : <>
          <div className="flex flex-wrap items-center justify-between gap-4">
            <span className="text-ui text-secondary">Commit Message Model</span>
            <Select aria-label="Commit Message Model" className="w-44" value={preferences.defaultCommitProfileId ?? ""} onChange={(event) => updatePreferences({ defaultCommitProfileId: event.target.value || null })}>
              <option value="">First available</option>
              {profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name}</option>)}
            </Select>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-4">
            <span className="text-ui text-secondary">Code Review Model</span>
            <Select aria-label="Code Review Model" className="w-44" value={preferences.defaultReviewProfileId ?? ""} onChange={(event) => updatePreferences({ defaultReviewProfileId: event.target.value || null })}>
              <option value="">First available</option>
              {profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name}</option>)}
            </Select>
          </div>
        </>}
    </section>

    <section className="space-y-3 rounded-lg border border-line bg-panel p-3.5">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">Commit &amp; Review Behavior</h3>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <span className="text-ui text-secondary">Commit Language</span>
        <Select aria-label="Commit Language" className="w-52" value={preferences.commitLanguage} onChange={(event) => updatePreferences({ commitLanguage: event.target.value as CommitLanguage })}>
          {(Object.keys(COMMIT_LANGUAGE_LABEL) as CommitLanguage[]).map((language) =>
            <option key={language} value={language}>{COMMIT_LANGUAGE_LABEL[language]}</option>)}
        </Select>
      </div>
      <label className="flex items-center justify-between gap-4">
        <span className="text-ui text-secondary">Conventional Commits</span>
        <Checkbox checked={preferences.conventionalCommits} onChange={(event) => updatePreferences({ conventionalCommits: event.target.checked })} />
      </label>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <span className="text-ui text-secondary">Recent Commit History Context</span>
        <div className="flex items-center gap-1.5">
          <IconButton
            label="Decrease recent commits"
            size="sm"
            disabled={preferences.includeRecentCommits <= 0}
            onClick={() => updatePreferences({ includeRecentCommits: Math.max(0, preferences.includeRecentCommits - 1) })}
            className="border-line bg-input"
          >–</IconButton>
          <span className="w-8 text-center font-mono text-xs text-primary">{preferences.includeRecentCommits}</span>
          <IconButton
            label="Increase recent commits"
            size="sm"
            disabled={preferences.includeRecentCommits >= 20}
            onClick={() => updatePreferences({ includeRecentCommits: Math.min(20, preferences.includeRecentCommits + 1) })}
            className="border-line bg-input"
          >+</IconButton>
        </div>
      </div>
      <label className="flex items-center justify-between gap-4">
        <span className="text-ui text-secondary">Review Before Commit</span>
        <Checkbox checked={preferences.reviewBeforeCommit} onChange={(event) => updatePreferences({ reviewBeforeCommit: event.target.checked })} />
      </label>
      <label className="block">
        <span className="text-ui text-secondary">Additional Commit Instructions</span>
        <textarea
          value={commitInstructions}
          onChange={(event) => {
            const next = event.target.value;
            setCommitInstructions(next);
            updatePreferencesDebounced({ customCommitInstructions: next });
          }}
          rows={2}
          placeholder="e.g. mention the affected module in the subject"
          className="mt-1 w-full resize-y rounded-md border border-line-strong bg-input px-2.5 py-1.5 text-[13px] text-primary outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-muted focus:border-accent focus:ring-2 focus:ring-accent/20"
        />
      </label>
      <label className="block">
        <span className="text-ui text-secondary">Additional Review Instructions</span>
        <textarea
          value={reviewInstructions}
          onChange={(event) => {
            const next = event.target.value;
            setReviewInstructions(next);
            updatePreferencesDebounced({ customReviewInstructions: next });
          }}
          rows={2}
          placeholder="e.g. focus on concurrency and error handling"
          className="mt-1 w-full resize-y rounded-md border border-line-strong bg-input px-2.5 py-1.5 text-[13px] text-primary outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-muted focus:border-accent focus:ring-2 focus:ring-accent/20"
        />
      </label>
    </section>
  </div>;
}
