import { CheckCircle2, Minus, Monitor, Moon, Plus, RotateCcw, Sun, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "../../api/tauri";
import { Button, fieldClassName, IconButton, Select } from "../../components/ui";
import { MAX_FONT_SIZE, MIN_FONT_SIZE, useSettingsStore, type PullMode, type ThemeMode } from "../../stores/settingsStore";
import { asAppError } from "../../types/ipc";

const SHORTCUTS: Array<[string, string]> = [
  ["⌘ 1 / ⌘ 0 / ⌘ 2", "Toggle Project / Commit / Stashes"],
  ["⌘ 9", "Toggle Git Log drawer"],
  ["⌘ P / ⇧ ⌘ O", "Quick Open file"],
  ["⇧ ⌘ F", "Find in Files"],
  ["⌘ O", "Open repository"],
  ["⌘ S", "Save current file"],
  ["⌘ W", "Close current tab or dialog"],
  ["⌘ K / ⌥ ⌘ K", "Commit / Commit & Push"],
  ["⇧ ⌘ K", "Push commits"],
  ["F7 / ⇧ F7", "Next / Previous change in Diff"],
  ["⌘ F", "Find in Editor or Diff"],
  ["⌘ ,", "Open Settings"],
];

function FontStepper({ label, value, onChange }: { label: string; value: number; onChange: (next: number) => void }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <span className="text-ui text-secondary">{label}</span>
      <div className="flex items-center gap-1.5">
        <IconButton label={`Decrease ${label}`} size="sm" disabled={value <= MIN_FONT_SIZE} onClick={() => onChange(value - 1)} className="border-line bg-input">
          <Minus size={12} />
        </IconButton>
        <span className="w-11 text-center font-mono text-xs text-primary">{value}px</span>
        <IconButton label={`Increase ${label}`} size="sm" disabled={value >= MAX_FONT_SIZE} onClick={() => onChange(value + 1)} className="border-line bg-input">
          <Plus size={12} />
        </IconButton>
      </div>
    </div>
  );
}

export default function SettingsDialog() {
  const {
    settingsOpen, setSettingsOpen, theme, setTheme,
    uiFontSize, setUiFontSize, editorFontSize, setEditorFontSize,
    pullMode, setPullMode, gitExecutable, setGitExecutable, resetDefaults,
  } = useSettingsStore();

  if (!settingsOpen) return null;
  return (
    <SettingsBody
      onClose={() => setSettingsOpen(false)}
      theme={theme} setTheme={setTheme}
      uiFontSize={uiFontSize} setUiFontSize={setUiFontSize}
      editorFontSize={editorFontSize} setEditorFontSize={setEditorFontSize}
      pullMode={pullMode} setPullMode={setPullMode}
      gitExecutable={gitExecutable} setGitExecutable={setGitExecutable}
      resetDefaults={resetDefaults}
    />
  );
}

function SettingsBody({
  onClose, theme, setTheme, uiFontSize, setUiFontSize, editorFontSize, setEditorFontSize,
  pullMode, setPullMode, gitExecutable, setGitExecutable, resetDefaults,
}: {
  onClose: () => void;
  theme: ThemeMode; setTheme: (theme: ThemeMode) => void;
  uiFontSize: number; setUiFontSize: (size: number) => void;
  editorFontSize: number; setEditorFontSize: (size: number) => void;
  pullMode: PullMode; setPullMode: (mode: PullMode) => void;
  gitExecutable: string; setGitExecutable: (path: string) => void;
  resetDefaults: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [gitPath, setGitPath] = useState(gitExecutable);
  const [gitVersion, setGitVersion] = useState<string | null>(null);
  const [gitError, setGitError] = useState<string | null>(null);
  const [testingGit, setTestingGit] = useState(false);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || dialog.open) return;
    dialog.showModal();
  }, []);

  useEffect(() => {
    setGitPath(gitExecutable);
  }, [gitExecutable]);

  useEffect(() => {
    let cancelled = false;
    void api.getGitVersion().then((ver) => { if (!cancelled) setGitVersion(ver); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, []);

  const applyGitPath = async () => {
    setTestingGit(true);
    setGitError(null);
    try {
      const trimmed = gitPath.trim();
      const version = await api.setGitExecutable(trimmed || null);
      setGitExecutable(trimmed);
      setGitVersion(version);
    } catch (error) {
      setGitError(asAppError(error).message);
    } finally {
      setTestingGit(false);
    }
  };

  const handleReset = () => {
    resetDefaults();
    setGitPath("");
    setGitError(null);
    void api.setGitExecutable(null).then(setGitVersion).catch(() => undefined);
  };

  const themeChoices: Array<{ id: ThemeMode; label: string; icon: typeof Moon }> = [
    { id: "dark", label: "Darcula", icon: Moon },
    { id: "light", label: "Light", icon: Sun },
    { id: "system", label: "System", icon: Monitor },
  ];

  return (
    <dialog
      ref={ref}
      aria-labelledby="settings-title"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
      className="fixed inset-x-0 top-0 mx-auto mt-14 w-[34rem] max-w-[calc(100%-32px)] rounded-lg border border-line-strong bg-overlay p-0 text-primary shadow-overlay backdrop:bg-editor/60"
    >
      <div className="flex h-11 items-center border-b border-line bg-chrome px-4">
        <h2 id="settings-title" className="text-ui font-semibold text-primary">Settings</h2>
        <IconButton label="Close settings" size="sm" onClick={onClose} className="ml-auto"><X size={15} /></IconButton>
      </div>

      <div className="max-h-[70vh] space-y-4 overflow-auto p-4">
        <section className="space-y-3 rounded-lg border border-line bg-panel p-3.5">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">Appearance</h3>
          <div className="flex items-center justify-between gap-4">
            <span className="text-ui text-secondary">Theme</span>
            <div role="radiogroup" aria-label="Theme" className="flex rounded-md border border-line bg-input p-0.5">
              {themeChoices.map((choice) => {
                const Icon = choice.icon;
                const active = theme === choice.id;
                return (
                  <button
                    key={choice.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setTheme(choice.id)}
                    className={`flex h-7 items-center gap-1.5 rounded px-2.5 text-xs font-medium transition-colors duration-150 ${active ? "bg-accent text-white" : "text-secondary hover:text-primary"}`}
                  >
                    <Icon size={12} />{choice.label}
                  </button>
                );
              })}
            </div>
          </div>
          <FontStepper label="UI Font Size" value={uiFontSize} onChange={setUiFontSize} />
          <FontStepper label="Editor Font Size" value={editorFontSize} onChange={setEditorFontSize} />
        </section>

        <section className="space-y-3 rounded-lg border border-line bg-panel p-3.5">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">Git</h3>
          <div className="flex items-center justify-between gap-4">
            <span className="text-ui text-secondary">Default Pull Strategy</span>
            <Select aria-label="Default Pull Strategy" value={pullMode} onChange={(event) => setPullMode(event.target.value as PullMode)} className="w-36">
              <option value="merge">Merge</option>
              <option value="rebase">Rebase</option>
            </Select>
          </div>
          <div>
            <label htmlFor="git-exec-input" className="text-ui text-secondary">Git Executable Path</label>
            <div className="mt-1.5 flex gap-2">
              <input
                id="git-exec-input"
                value={gitPath}
                onChange={(event) => setGitPath(event.target.value)}
                onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void applyGitPath(); } }}
                placeholder="git (resolved from PATH)"
                className={`h-8 flex-1 px-2.5 font-mono text-xs ${fieldClassName}`}
              />
              <Button variant="secondary" size="sm" disabled={testingGit} onClick={() => void applyGitPath()} className="h-8">
                {testingGit ? "Testing…" : "Apply & Test"}
              </Button>
            </div>
            {gitVersion && !gitError && (
              <div className="mt-1.5 flex items-center gap-1.5 text-xs text-success">
                <CheckCircle2 size={12} /><span>{gitVersion}</span>
              </div>
            )}
            {gitError && <div className="mt-1.5 text-xs text-danger">{gitError}</div>}
          </div>
        </section>

        <section className="space-y-2 rounded-lg border border-line bg-panel p-3.5">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">Keyboard Shortcuts</h3>
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {SHORTCUTS.map(([keys, desc]) => (
              <div key={keys} className="flex items-center justify-between gap-2 rounded px-1.5 py-1 text-xs">
                <span className="truncate text-secondary">{desc}</span>
                <kbd className="kbd shrink-0 font-mono text-[10px]">{keys}</kbd>
              </div>
            ))}
          </div>
        </section>
      </div>

      <div className="flex items-center justify-between border-t border-line bg-chrome px-4 py-3">
        <Button variant="ghost" size="sm" onClick={handleReset}><RotateCcw size={13} />Reset to Defaults</Button>
        <Button variant="primary" size="sm" onClick={onClose}>Done</Button>
      </div>
    </dialog>
  );
}
