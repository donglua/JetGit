import {
  Check, CheckCircle2, Copy, Download, Keyboard, Minus, Monitor, Moon, Palette, Plus, RotateCcw,
  Sparkles, Sun, Terminal, Trash2, X, type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "../../api/tauri";
import { Badge, Button, fieldClassName, IconButton, Select } from "../../components/ui";
import { usePanelDrag } from "../../components/usePanelDrag";
import { useAiStore } from "../../stores/aiStore";
import {
  MAX_FONT_SIZE, MIN_FONT_SIZE, useSettingsStore, type PullMode, type SettingsTab, type ThemeMode,
} from "../../stores/settingsStore";
import { asAppError, type CliStatus } from "../../types/ipc";
import { formatShortcut } from "../../utils/platform";
import AiSettingsSection from "./AiSettingsSection";

/**
 * Joins accelerator chords into one display label. Chords are platform-neutral
 * (`Mod`), so macOS renders `⌘N` / `⇧⌘K` while other platforms render `Ctrl+N` /
 * `Ctrl+Shift+K`; key-only chords such as `F7` pass through unchanged.
 */
const chordLabel = (...chords: string[]) => chords.map((chord) => formatShortcut(chord)).join(" / ");

/**
 * Rendered in the Keyboard Shortcuts section. Rows combining three chords are
 * flagged `wide` so they take the full grid width instead of squeezing their
 * description next to an oversized key badge.
 */
const SHORTCUTS: ReadonlyArray<{ keys: string; description: string; wide?: boolean }> = [
  { keys: chordLabel("Mod+1", "Mod+0", "Mod+2"), description: "Toggle Project / Commit / Stashes", wide: true },
  { keys: chordLabel("Mod+9"), description: "Toggle Git Log drawer" },
  { keys: chordLabel("Mod+P", "Shift+Mod+O"), description: "Quick Open file" },
  { keys: chordLabel("Mod+E"), description: "Recent Files" },
  { keys: chordLabel("Shift+Mod+F"), description: "Find in Files" },
  { keys: chordLabel("Mod+O"), description: "Open repository" },
  { keys: chordLabel("Mod+N"), description: "New Window" },
  { keys: chordLabel("Mod+S"), description: "Save current file" },
  { keys: chordLabel("Mod+W"), description: "Close current tab or dialog" },
  { keys: chordLabel("Mod+K", "Alt+Mod+K"), description: "Commit / Commit & Push" },
  { keys: chordLabel("Mod+Enter"), description: "Commit (in commit box)" },
  { keys: chordLabel("Shift+Mod+Enter", "Alt+Mod+Enter"), description: "Commit & Push (in commit box)", wide: true },
  { keys: chordLabel("Alt+Up", "Alt+Down"), description: "Cycle commit history" },
  { keys: chordLabel("Alt+A"), description: "Toggle Amend (in commit box)" },
  { keys: chordLabel("Alt+G"), description: "AI Generate Commit Message (in commit box)" },
  { keys: chordLabel("Mod+8"), description: "Toggle AI Review panel" },
  { keys: chordLabel("Shift+Mod+K"), description: "Push commits" },
  { keys: chordLabel("F7", "Shift+F7"), description: "Next / Previous change in Diff" },
  { keys: chordLabel("Mod+F"), description: "Find in Editor or Diff" },
  { keys: chordLabel("Mod+,"), description: "Open Settings" },
];

const SETTINGS_TABS: ReadonlyArray<{ id: SettingsTab; label: string; icon: LucideIcon }> = [
  { id: "appearance", label: "Appearance", icon: Palette },
  { id: "git", label: "Git", icon: Terminal },
  { id: "ai", label: "AI Models", icon: Sparkles },
  { id: "shortcuts", label: "Shortcuts", icon: Keyboard },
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

/**
 * Command line launcher (`jetgit`) install state. Renders nothing while the
 * status is loading or when the platform has no launcher support, so Linux and
 * Windows simply do not see the section. Every mutation replaces the local
 * status with the one the backend reports, which keeps the Install / Reinstall
 * wording honest after an install or uninstall.
 */
function CliSection() {
  const [cliStatus, setCliStatus] = useState<CliStatus | null>(null);
  const [pending, setPending] = useState<"install" | "uninstall" | null>(null);
  const [cliError, setCliError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void api.getCliStatus().then((next) => { if (!cancelled) setCliStatus(next); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1200);
    return () => clearTimeout(timer);
  }, [copied]);

  if (!cliStatus?.supported) return null;

  const run = async (action: "install" | "uninstall") => {
    setPending(action);
    setCliError(null);
    try {
      const next = action === "install" ? await api.installCli() : await api.uninstallCli();
      setCliStatus(next);
      setCopied(false);
    } catch (error) {
      setCliError(asAppError(error).message);
    } finally {
      setPending(null);
    }
  };

  const copyPathHint = async () => {
    const hint = cliStatus.pathHint;
    if (!hint) return;
    try {
      await navigator.clipboard.writeText(hint);
      setCopied(true);
    } catch (error) {
      setCliError(asAppError(error).message);
    }
  };

  const busy = pending !== null;
  const installLabel = pending === "install" ? "Installing…" : cliStatus.installed ? "Reinstall" : "Install";

  return (
    <section className="space-y-3 rounded-lg border border-line bg-panel p-3.5">
      <div className="flex items-center gap-2">
        <Terminal size={13} aria-hidden="true" className="shrink-0 text-muted" />
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">Command Line (jetgit)</h3>
        <Badge tone={cliStatus.installed ? "success" : "neutral"} className="ml-auto">
          {cliStatus.installed ? "Installed" : "Not installed"}
        </Badge>
      </div>
      <div className="flex items-center justify-between gap-3">
        <span className="shrink-0 text-ui text-secondary">Install Path</span>
        <code
          title={cliStatus.installPath ?? undefined}
          className="min-w-0 truncate rounded-md border border-line bg-editor px-2 py-1 font-mono text-[11px] text-primary select-text"
        >
          {cliStatus.installPath ?? "Unavailable"}
        </code>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" size="sm" disabled={busy} onClick={() => void run("install")}>
          <Download size={13} />{installLabel}
        </Button>
        {cliStatus.installed && (
          <Button variant="danger" size="sm" disabled={busy} onClick={() => void run("uninstall")}>
            <Trash2 size={13} />{pending === "uninstall" ? "Removing…" : "Uninstall"}
          </Button>
        )}
      </div>
      {!cliStatus.inPath && cliStatus.pathHint && (
        <div className="space-y-1.5">
          <div className="text-xs text-warning">Add the install directory to PATH to run `jetgit` from a terminal:</div>
          <div className="flex items-start gap-2">
            <code className="min-w-0 flex-1 overflow-x-auto rounded-md border border-line bg-editor px-2.5 py-2 font-mono text-[11px] leading-5 text-secondary select-text">
              {cliStatus.pathHint}
            </code>
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => void copyPathHint()} className="shrink-0">
              {copied ? <Check size={12} className="text-success" /> : <Copy size={12} />}
              {copied ? "Copied" : "Copy"}
            </Button>
          </div>
        </div>
      )}
      {cliError && <div className="text-xs text-danger">{cliError}</div>}
    </section>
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
  // The panel moves on its own; the window and the workbench behind it stay put.
  const panelDrag = usePanelDrag<HTMLDialogElement>();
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

  const tab = useSettingsStore((state) => state.settingsTab);
  const aiConfigLoaded = useAiStore((state) => state.configLoaded);

  useEffect(() => {
    // The AI page renders from the shared config, which another window may own.
    if (tab === "ai" && !aiConfigLoaded) void useAiStore.getState().loadConfig();
  }, [tab, aiConfigLoaded]);

  const appearancePanel = <section className="space-y-3 rounded-lg border border-line bg-panel p-3.5">
    <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">Appearance</h3>
    <div className="flex flex-wrap items-center justify-between gap-4">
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
  </section>;

  const gitPanel = <>
    <section className="space-y-3 rounded-lg border border-line bg-panel p-3.5">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">Git</h3>
      <div className="flex flex-wrap items-center justify-between gap-4">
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
            className={`min-h-8 flex-1 px-2.5 py-1 font-mono text-xs ${fieldClassName}`}
          />
          <Button variant="secondary" size="sm" disabled={testingGit} onClick={() => void applyGitPath()} className="min-h-8">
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
    <CliSection />
  </>;

  const shortcutsPanel = <section className="space-y-2 rounded-lg border border-line bg-panel p-3.5">
    <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">Keyboard Shortcuts</h3>
    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
      {SHORTCUTS.map(({ keys, description, wide }) => (
        <div
          key={description}
          className={`flex items-center justify-between gap-2 rounded px-1.5 py-1 text-xs ${wide ? "sm:col-span-2" : ""}`}
        >
          <span className="truncate text-secondary">{description}</span>
          <kbd className="kbd shrink-0 font-mono text-[10px]">{keys}</kbd>
        </div>
      ))}
    </div>
  </section>;

  return (
    <dialog
      ref={(node) => { ref.current = node; panelDrag.panelRef.current = node; }}
      aria-labelledby="settings-title"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
      style={panelDrag.offsetStyle}
      className="fixed inset-x-0 top-0 mx-auto mt-14 flex h-[36rem] max-h-[82vh] w-[46rem] max-w-[calc(100%-32px)] flex-col rounded-lg border border-line-strong bg-overlay p-0 text-primary shadow-overlay backdrop:bg-editor/60"
    >
      {/* The header is the grab handle: dragging it slides this panel alone, with
          the window and the workbench behind it untouched. */}
      <div
        {...panelDrag.dragProps}
        className={`flex min-h-11 shrink-0 items-center border-b border-line bg-chrome px-4 py-1.5 select-none ${panelDrag.dragging ? "cursor-grabbing" : "cursor-grab"}`}
      >
        <h2 id="settings-title" className="text-ui font-semibold leading-snug text-primary">Settings</h2>
        <IconButton label="Close settings" size="sm" onClick={onClose} className="ml-auto"><X size={15} /></IconButton>
      </div>

      <div className="flex min-h-0 flex-1">
        <nav {...panelDrag.dragProps} aria-label="Settings sections" className={`w-48 shrink-0 space-y-0.5 overflow-y-auto border-r border-line bg-chrome p-2 ${panelDrag.dragging ? "cursor-grabbing" : "cursor-grab"}`}>
          {SETTINGS_TABS.map((entry) => {
            const Icon = entry.icon;
            const active = tab === entry.id;
            return <button
              key={entry.id}
              type="button"
              aria-current={active ? "page" : undefined}
              onClick={() => useSettingsStore.getState().openSettings(entry.id)}
              className={`flex min-h-8 w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-ui leading-snug transition-colors duration-150 ${
                active ? "bg-active font-medium text-primary" : "text-secondary hover:bg-hover hover:text-primary"
              }`}
            >
              <Icon size={13} className="shrink-0" aria-hidden="true" /><span className="min-w-0 truncate">{entry.label}</span>
            </button>;
          })}
        </nav>

        <div {...panelDrag.dragProps} className={`min-h-0 flex-1 space-y-4 overflow-y-auto p-4 ${panelDrag.dragging ? "cursor-grabbing" : "cursor-grab"}`}>
          {tab === "appearance" && appearancePanel}
          {tab === "git" && gitPanel}
          {tab === "ai" && <AiSettingsSection />}
          {tab === "shortcuts" && shortcutsPanel}
        </div>
      </div>

      <div {...panelDrag.dragProps} className={`flex shrink-0 items-center justify-between border-t border-line bg-chrome px-4 py-3 ${panelDrag.dragging ? "cursor-grabbing" : "cursor-grab"}`}>
        <Button variant="ghost" size="sm" onClick={handleReset}><RotateCcw size={13} />Reset to Defaults</Button>
        <Button variant="primary" size="sm" onClick={onClose}>Done</Button>
      </div>
    </dialog>
  );
}
