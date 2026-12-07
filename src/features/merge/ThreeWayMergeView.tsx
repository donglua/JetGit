import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { bracketMatching } from "@codemirror/language";
import { searchKeymap } from "@codemirror/search";
import { Compartment, EditorState } from "@codemirror/state";
import { Decoration, EditorView, highlightActiveLine, keymap, lineNumbers } from "@codemirror/view";
import { Check, Columns3, GitMerge, LoaderCircle } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../api/tauri";
import { Badge, Button } from "../../components/ui";
import { asAppError, type MergeConflictData } from "../../types/ipc";
import { useEditorStore, type WorkbenchTab } from "../../stores/editorStore";
import { confirmAction } from "../../stores/dialogStore";
import { useGitStore } from "../../stores/gitStore";
import { acceptAllNonConflictingText, assembleResolvedText, countRemainingConflicts, createMergeState, resolveConflict, type ConflictChoice, type MergeState } from "../../utils/mergeState";
import { createEditorTheme, useResolvedTheme } from "../editor/darculaTheme";
import { loadLanguageExtension } from "../editor/languages";

function conflictDecorations(ranges: [number, number][]) {
  return EditorView.decorations.of((view) => {
    const decorations = [];
    for (const [start, end] of ranges) {
      if (end < start) continue;
      for (let line = Math.max(1, start); line <= end && line <= view.state.doc.lines; line += 1) {
        decorations.push(Decoration.line({ class: "cm-merge-conflict-line" }).range(view.state.doc.line(line).from));
      }
    }
    return Decoration.set(decorations, true);
  });
}

export default function ThreeWayMergeView({ tab }: { tab: WorkbenchTab }) {
  const repo = tab.repoPath;
  const { closeTab, setDirtyContent } = useEditorStore();
  const [data, setData] = useState<MergeConflictData | null>(null);
  const [mergeState, setMergeState] = useState<MergeState | null>(null);
  const [result, setResult] = useState("");
  const [manualEdited, setManualEdited] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [applyError, setApplyError] = useState<string | null>(null);
  const loadRequest = useRef(0);
  const leftHost = useRef<HTMLDivElement>(null);
  const centerHost = useRef<HTMLDivElement>(null);
  const rightHost = useRef<HTMLDivElement>(null);
  const left = useRef<EditorView | null>(null);
  const center = useRef<EditorView | null>(null);
  const right = useRef<EditorView | null>(null);
  const programmatic = useRef(false);
  const themeCompartment = useRef(new Compartment());
  const resolvedTheme = useResolvedTheme();
  const resolvedThemeRef = useRef(resolvedTheme);
  resolvedThemeRef.current = resolvedTheme;

  useEffect(() => {
    const request = ++loadRequest.current;
    void api.getMergeConflict(repo, tab.path).then((conflict) => {
      if (request !== loadRequest.current) return;
      const existingDraft = useEditorStore.getState().dirtyContent[tab.id];
      const initialResult = existingDraft ?? acceptAllNonConflictingText(conflict);
      setData(conflict); setMergeState(createMergeState(conflict)); setResult(initialResult); setManualEdited(existingDraft !== undefined); setError(null); setApplyError(null);
    }).catch((reason) => {
      if (request === loadRequest.current) setError(asAppError(reason).message);
    });
    return () => { loadRequest.current += 1; left.current?.destroy(); center.current?.destroy(); right.current?.destroy(); };
  }, [repo, tab.path]);

  useEffect(() => {
    if (!data || !mergeState || !leftHost.current || !centerHost.current || !rightHost.current) return;
    let disposed = false;
    const scrollCleanups: (() => void)[] = [];
    void loadLanguageExtension(tab.path).then((language) => {
      if (disposed) return;
      const conflicts = data.regions.flatMap((region) => "conflict" in region ? [region.conflict] : []);
      const common = [lineNumbers(), highlightActiveLine(), history(), bracketMatching(), themeCompartment.current.of(createEditorTheme(resolvedThemeRef.current === "dark")), language, EditorView.lineWrapping, keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap])];
      left.current = new EditorView({ parent: leftHost.current!, state: EditorState.create({ doc: data.ours, extensions: [common, EditorState.readOnly.of(true), conflictDecorations(conflicts.map((item) => [item.oursStartLine + 1, item.oursEndLine]))] }) });
      right.current = new EditorView({ parent: rightHost.current!, state: EditorState.create({ doc: data.theirs, extensions: [common, EditorState.readOnly.of(true), conflictDecorations(conflicts.map((item) => [item.theirsStartLine + 1, item.theirsEndLine]))] }) });
      center.current = new EditorView({ parent: centerHost.current!, state: EditorState.create({ doc: result, extensions: [common, EditorView.updateListener.of((update) => { if (update.docChanged) { const nextText = update.state.doc.toString(); setResult(nextText); if (!programmatic.current) { setManualEdited(true); setDirtyContent(tab.id, nextText); } } })] }) });
      const views = [left.current, center.current, right.current];
      let syncing = false;
      views.forEach((source) => {
        const handler = () => {
          if (syncing) return; syncing = true;
          const ratio = source.scrollDOM.scrollTop / Math.max(1, source.scrollDOM.scrollHeight - source.scrollDOM.clientHeight);
          views.filter((target) => target !== source).forEach((target) => { target.scrollDOM.scrollTop = ratio * (target.scrollDOM.scrollHeight - target.scrollDOM.clientHeight); });
          syncing = false;
        };
        source.scrollDOM.addEventListener("scroll", handler);
        scrollCleanups.push(() => source.scrollDOM.removeEventListener("scroll", handler));
      });
    });
    return () => { disposed = true; scrollCleanups.forEach((cleanup) => cleanup()); left.current?.destroy(); center.current?.destroy(); right.current?.destroy(); left.current = null; center.current = null; right.current = null; };
  }, [data, mergeState === null]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const effect = themeCompartment.current.reconfigure(createEditorTheme(resolvedTheme === "dark"));
    left.current?.dispatch({ effects: effect });
    center.current?.dispatch({ effects: effect });
    right.current?.dispatch({ effects: effect });
  }, [resolvedTheme]);

  const replaceCenter = (text: string, markDirty = true) => {
    programmatic.current = true;
    center.current?.dispatch({ changes: { from: 0, to: center.current.state.doc.length, insert: text } });
    programmatic.current = false;
    setResult(text); setManualEdited(false);
    setDirtyContent(tab.id, markDirty ? text : undefined);
  };
  const choose = (id: number, choice: ConflictChoice) => {
    if (!mergeState) return;
    const next = resolveConflict(mergeState, id, choice);
    setMergeState(next); replaceCenter(assembleResolvedText(next));
  };
  const chooseAll = (choice: ConflictChoice) => {
    if (!data) return;
    let next = mergeState!;
    data.regions.forEach((region) => { if ("conflict" in region) next = resolveConflict(next, region.conflict.id, choice); });
    setMergeState(next); replaceCenter(assembleResolvedText(next));
  };
  const remaining = mergeState ? countRemainingConflicts(mergeState) : 0;
  const apply = async () => {
    if (!repo || !mergeState) return;
    if (remaining > 0 && !(await confirmAction({ title: "Conflict markers remain", message: "Apply your manual edits and mark the file as resolved?", confirmLabel: "Apply Anyway" }))) return;
    setSaving(true);
    setApplyError(null);
    try { await api.applyMergeResolution(repo, tab.path, center.current?.state.doc.toString() ?? result); setDirtyContent(tab.id); await useGitStore.getState().refreshStatus(repo); void closeTab(tab.id); }
    catch (reason) { setApplyError(asAppError(reason).message); }
    finally { setSaving(false); }
  };
  if (error) return <div role="alert" className="h-full bg-editor p-5 text-danger">{error}</div>;
  if (!data || !mergeState) return <div className="flex h-full items-center justify-center gap-2 bg-editor text-muted"><LoaderCircle size={16} className="animate-spin" />Loading conflict…</div>;
  const conflicts = data.regions.flatMap((region) => "conflict" in region ? [region.conflict] : []);
  return <div className="flex h-full min-h-0 flex-col bg-editor">
    <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-b border-line bg-chrome px-3 py-2 text-ui">
      <GitMerge size={15} className="shrink-0 text-vcs-conflict" /><span className="max-w-56 truncate font-medium text-primary" title={tab.path}>{tab.path}</span><Badge tone={remaining ? "danger" : "success"}>{remaining} unresolved</Badge>
      <div className="ml-auto flex flex-wrap justify-end gap-1">
        <Button variant="ghost" size="sm" onClick={() => chooseAll("ours")}>Accept Left (Ours)</Button>
        <Button variant="ghost" size="sm" onClick={() => chooseAll("theirs")}>Accept Right (Theirs)</Button>
        <Button variant="ghost" size="sm" onClick={() => { setMergeState(createMergeState(data)); replaceCenter(acceptAllNonConflictingText(data), false); }}>Apply Non-Conflicting</Button>
        <Button variant="primary" size="sm" disabled={saving || (remaining > 0 && !manualEdited)} onClick={() => void apply()}><Check size={13} />Apply &amp; Mark Resolved</Button>
      </div>
    </div>
    {applyError && <div role="alert" className="shrink-0 border-b border-danger/30 bg-danger/10 px-3 py-2 text-ui text-danger">{applyError}</div>}
    <div className="grid min-h-0 flex-1 grid-cols-3 gap-px bg-line">
      {([["Ours", leftHost], ["Result", centerHost], ["Theirs", rightHost]] as const).map(([label, ref]) => <div key={label} className="flex min-h-0 min-w-0 flex-col bg-editor"><div className={`flex h-8 shrink-0 items-center border-b border-line px-2.5 text-xs ${label === "Result" ? "bg-selected font-medium text-accent-text" : "bg-panel text-secondary"}`}><Columns3 size={12} className="mr-1.5" />{label}{label === "Result" && <span className="ml-auto text-[10px] font-normal text-muted">Editable</span>}</div><div ref={ref} className="min-h-0 flex-1 overflow-hidden select-text" /></div>)}
    </div>
    {!!conflicts.length && <div className="flex max-h-24 shrink-0 gap-2 overflow-auto border-t border-line bg-chrome p-2.5">
      {conflicts.map((conflict) => <div key={conflict.id} className="flex shrink-0 items-center gap-1 rounded-md border border-danger/30 bg-danger/10 px-2 py-1 text-xs text-secondary"><span className="mr-1 text-danger">Conflict {conflict.id + 1} · {mergeState.choices[conflict.id]}</span><Button variant="ghost" size="xs" title="Accept Ours" aria-label={`Accept ours for conflict ${conflict.id + 1}`} onClick={() => choose(conflict.id, "ours")} className="font-mono">&gt;&gt;</Button><Button variant="ghost" size="xs" title="Accept Theirs" aria-label={`Accept theirs for conflict ${conflict.id + 1}`} onClick={() => choose(conflict.id, "theirs")} className="font-mono">&lt;&lt;</Button><Button variant="ghost" size="xs" onClick={() => choose(conflict.id, "both")}>Both</Button><Button variant="ghost" size="xs" aria-label={`Dismiss conflict ${conflict.id + 1}`} onClick={() => choose(conflict.id, "dismissed")}>×</Button></div>)}
    </div>}
  </div>;
}
