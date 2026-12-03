import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { bracketMatching } from "@codemirror/language";
import { searchKeymap } from "@codemirror/search";
import { EditorState } from "@codemirror/state";
import { Decoration, EditorView, highlightActiveLine, keymap, lineNumbers } from "@codemirror/view";
import { Check, Columns3, GitMerge, LoaderCircle } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../api/tauri";
import { asAppError, type MergeConflictData } from "../../types/ipc";
import { useEditorStore, type WorkbenchTab } from "../../stores/editorStore";
import { useGitStore } from "../../stores/gitStore";
import { acceptAllNonConflictingText, assembleResolvedText, countRemainingConflicts, createMergeState, resolveConflict, type ConflictChoice, type MergeState } from "../../utils/mergeState";
import { darculaTheme } from "../editor/darculaTheme";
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
      const common = [lineNumbers(), highlightActiveLine(), history(), bracketMatching(), darculaTheme, language, EditorView.lineWrapping, keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap])];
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
    if (remaining > 0 && !window.confirm("Conflict markers remain. Apply your manual edits and mark resolved?")) return;
    setSaving(true);
    setApplyError(null);
    try { await api.applyMergeResolution(repo, tab.path, center.current?.state.doc.toString() ?? result); setDirtyContent(tab.id); await useGitStore.getState().refreshStatus(repo); closeTab(tab.id); }
    catch (reason) { setApplyError(asAppError(reason).message); }
    finally { setSaving(false); }
  };
  if (error) return <div className="p-5 text-[#F75464]">{error}</div>;
  if (!data || !mergeState) return <div className="flex h-full items-center justify-center gap-2 text-[#868A91]"><LoaderCircle size={16} className="animate-spin" />Loading conflict…</div>;
  const conflicts = data.regions.flatMap((region) => "conflict" in region ? [region.conflict] : []);
  return <div className="flex h-full min-h-0 flex-col bg-[#1E1F22]">
    <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-2 border-b border-[#393B40] bg-[#2B2D30] px-3 py-1.5 text-[13px]">
      <GitMerge size={15} className="text-[#F75464]" /><span className="max-w-56 truncate" title={tab.path}>{tab.path}</span><span className={`rounded px-1.5 py-0.5 text-[11px] ${remaining ? "bg-[#63363B] text-[#F7A3AC]" : "bg-[#355D3A] text-[#9CD6A5]"}`}>{remaining} unresolved</span>
      <div className="ml-auto flex gap-1"><button onClick={() => chooseAll("ours")} className="rounded px-2 py-1 hover:bg-[#35373B]">Accept Left (Ours)</button><button onClick={() => chooseAll("theirs")} className="rounded px-2 py-1 hover:bg-[#35373B]">Accept Right (Theirs)</button><button onClick={() => { setMergeState(createMergeState(data)); replaceCenter(acceptAllNonConflictingText(data), false); }} className="rounded px-2 py-1 hover:bg-[#35373B]">Apply Non-Conflicting</button><button disabled={saving || (remaining > 0 && !manualEdited)} onClick={() => void apply()} className="flex items-center gap-1 rounded bg-[#3574F0] px-3 py-1 text-white"><Check size={13} />Apply & Mark Resolved</button></div>
    </div>
    {applyError && <div className="shrink-0 border-b border-[#5E383D] bg-[#38292C] px-3 py-2 text-[13px] text-[#F7A3AC]">{applyError}</div>}
    <div className="grid min-h-0 flex-1 grid-cols-3 gap-px bg-[#393B40]">
      {([["Ours", leftHost], ["Result", centerHost], ["Theirs", rightHost]] as const).map(([label, ref]) => <div key={label} className="flex min-h-0 min-w-0 flex-col bg-[#1E1F22]"><div className="flex h-7 shrink-0 items-center border-b border-[#393B40] px-2 text-xs text-[#868A91]"><Columns3 size={12} className="mr-1" />{label}</div><div ref={ref} className="min-h-0 flex-1 overflow-hidden select-text" /></div>)}
    </div>
    {!!conflicts.length && <div className="flex max-h-24 shrink-0 gap-2 overflow-auto border-t border-[#393B40] bg-[#2B2D30] p-2">
      {conflicts.map((conflict) => <div key={conflict.id} className="flex shrink-0 items-center gap-1 rounded border border-[#5E383D] bg-[#38292C] px-2 py-1 text-xs"><span className="mr-1 text-[#F7A3AC]">Conflict {conflict.id + 1} · {mergeState.choices[conflict.id]}</span><button title="Accept Ours" onClick={() => choose(conflict.id, "ours")} className="rounded px-1.5 py-0.5 hover:bg-[#63363B]">&gt;&gt;</button><button title="Accept Theirs" onClick={() => choose(conflict.id, "theirs")} className="rounded px-1.5 py-0.5 hover:bg-[#63363B]">&lt;&lt;</button><button title="Accept Both" onClick={() => choose(conflict.id, "both")} className="rounded px-1.5 py-0.5 hover:bg-[#63363B]">Both</button><button title="Dismiss" onClick={() => choose(conflict.id, "dismissed")} className="rounded px-1.5 py-0.5 hover:bg-[#63363B]">×</button></div>)}
    </div>}
  </div>;
}
