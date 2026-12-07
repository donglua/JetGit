import {
  AlertTriangle, Check, ChevronDown, Copy, ExternalLink, Info, LoaderCircle, Send, ShieldCheck,
  Sparkles, Square, Trash2, X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Badge, Button, IconButton, Select } from "../../components/ui";
import { useAiStore, countBySeverity, findingCounts, visibleFindings, type SeverityFilter } from "../../stores/aiStore";
import { useEditorStore } from "../../stores/editorStore";
import { useGitStore } from "../../stores/gitStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import type { ReviewCategory, ReviewFinding, ReviewSeverity, ReviewVerdict } from "../../types/ipc";
import { profileLabel } from "../../utils/aiPresets";
import SimpleMarkdown from "./SimpleMarkdown";

const VERDICT_LABEL: Record<ReviewVerdict, string> = { pass: "Pass", warning: "Suggestions", highRisk: "High Risk" };
const VERDICT_TONE: Record<ReviewVerdict, "success" | "warning" | "danger"> = {
  pass: "success", warning: "warning", highRisk: "danger",
};
const SEVERITY_TONE: Record<ReviewSeverity, "danger" | "warning" | "neutral"> = {
  error: "danger", warning: "warning", info: "neutral",
};
const SEVERITY_ICON: Record<ReviewSeverity, typeof Info> = {
  error: AlertTriangle, warning: AlertTriangle, info: Info,
};
const CATEGORY_LABEL: Record<ReviewCategory, string> = {
  bug: "Bug", security: "Security", performance: "Performance", logic: "Logic", style: "Style",
};

function FindingCard({ finding, dismissed }: { finding: ReviewFinding; dismissed: boolean }) {
  const repo = useWorkspaceStore((state) => state.activeRepo);
  const status = useGitStore((state) => state.status);
  const [copied, setCopied] = useState(false);
  const SeverityIcon = SEVERITY_ICON[finding.severity];

  // A finding in a changed file opens an inline diff; anything else opens source.
  const changedEntry = repo && status
    ? [...status.changes, ...status.untracked, ...status.conflicts].find((change) => change.path === finding.file)
    : undefined;
  const isChanged = Boolean(changedEntry);
  const revealAtLine = (sourceOnly: boolean) => {
    if (!finding.file) return;
    if (finding.line) {
      if (sourceOnly || !changedEntry) useEditorStore.getState().openSourceAtLine(finding.file, finding.line);
      // A renamed file is diffed against its previous path, so pass it through.
      else useEditorStore.getState().openWorkingDiffAtLine(finding.file, changedEntry.oldPath, finding.line);
    } else if (sourceOnly || !changedEntry) {
      useEditorStore.getState().openSource(finding.file, false);
    } else {
      useEditorStore.getState().openWorkingDiff(finding.file, changedEntry.oldPath, false);
    }
  };

  const copySnippet = async () => {
    if (!finding.codeSnippet) return;
    try {
      await navigator.clipboard.writeText(finding.codeSnippet);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard blocked in this host */ }
  };

  return <article className={`rounded-lg border p-2.5 transition-opacity duration-150 ${
    dismissed ? "border-line bg-transparent opacity-55" : "border-line bg-panel"
  }`}>
    <div className="mb-1 flex items-center gap-1.5">
      <Badge tone={SEVERITY_TONE[finding.severity]} className="gap-1">
        <SeverityIcon size={10} aria-hidden="true" />{finding.severity}
      </Badge>
      <span className="text-[11px] text-muted">{CATEGORY_LABEL[finding.category]}</span>
      <div className="ml-auto flex items-center gap-0.5">
        <IconButton
          label={dismissed ? "Restore finding" : "Dismiss finding"}
          size="sm"
          onClick={() => dismissed
            ? useAiStore.getState().restoreFinding(finding.id)
            : useAiStore.getState().dismissFinding(finding.id)}
        >
          {dismissed ? <Check size={12} /> : <X size={12} />}
        </IconButton>
      </div>
    </div>
    <h3 className="text-ui font-medium text-primary">{finding.title}</h3>
    <div className="mt-1 flex items-center gap-1">
      <button
        type="button"
        onClick={() => revealAtLine(false)}
        disabled={!finding.file}
        className="min-w-0 truncate rounded font-mono text-[11px] text-accent-text transition-colors duration-150 hover:underline disabled:no-underline disabled:text-muted"
        title={isChanged ? "Open in diff" : "Open in source"}
      >
        {finding.file}{finding.line ? `:${finding.line}${finding.endLine ? `-${finding.endLine}` : ""}` : ""}
      </button>
      {isChanged && <IconButton label="Open in Source" size="sm" onClick={() => revealAtLine(true)}><ExternalLink size={11} /></IconButton>}
    </div>
    <p className="mt-1.5 text-[13px] leading-5 text-secondary">{finding.explanation}</p>
    {finding.suggestion && <p className="mt-1 text-[13px] leading-5 text-muted"><span className="font-medium text-secondary">Suggestion: </span>{finding.suggestion}</p>}
    {finding.codeSnippet && <div className="group relative mt-1.5 overflow-hidden rounded-md border border-line bg-editor">
      <button
        type="button"
        onClick={() => void copySnippet()}
        className="absolute right-1 top-1 rounded p-1 text-muted opacity-0 transition-opacity duration-150 hover:bg-hover hover:text-primary group-hover:opacity-100"
        aria-label={copied ? "Copied" : "Copy snippet"}
      >
        {copied ? <Check size={11} /> : <Copy size={11} />}
      </button>
      <pre className="overflow-x-auto p-2 pr-7 font-mono text-[12px] leading-relaxed text-primary"><code>{finding.codeSnippet}</code></pre>
    </div>}
  </article>;
}

function EmptyStatePanel() {
  return <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
    <Sparkles size={28} strokeWidth={1.5} className="text-muted" aria-hidden="true" />
    <div className="text-ui font-medium text-primary">No AI model configured</div>
    <p className="max-w-64 text-[13px] leading-5 text-muted">Add a model profile to review your selected changes before committing.</p>
    <Button size="sm" variant="primary" onClick={() => useSettingsStore.getState().openSettings("ai")}>Configure AI Models</Button>
  </div>;
}

export default function AiReviewPanel() {
  const repo = useWorkspaceStore((state) => state.activeRepo);
  const setAiReviewVisible = useWorkspaceStore((state) => state.setAiReviewVisible);
  const config = useAiStore((state) => state.config);
  const reviewStatus = useAiStore((state) => state.reviewStatus);
  const reviewResult = useAiStore((state) => state.reviewResult);
  const reviewError = useAiStore((state) => state.reviewError);
  const reviewStale = useAiStore((state) => state.reviewStale);
  const reviewStreamingChars = useAiStore((state) => state.reviewStreamingChars);
  const dismissedFindingIds = useAiStore((state) => state.dismissedFindingIds);
  const severityFilter = useAiStore((state) => state.severityFilter);
  const showDismissed = useAiStore((state) => state.showDismissed);
  const reviewProfileOverrideId = useAiStore((state) => state.reviewProfileOverrideId);
  const chatMessages = useAiStore((state) => state.chatMessages);
  const chatStreaming = useAiStore((state) => state.chatStreaming);
  const [draft, setDraft] = useState("");
  const chatEndRef = useRef<HTMLDivElement>(null);

  const profiles = config?.profiles ?? [];
  const findings = useMemo(
    () => visibleFindings(reviewResult, dismissedFindingIds, severityFilter, showDismissed),
    [reviewResult, dismissedFindingIds, severityFilter, showDismissed],
  );
  const counts = useMemo(() => countBySeverity(reviewResult, dismissedFindingIds), [reviewResult, dismissedFindingIds]);
  const open = useMemo(() => findingCounts(reviewResult, dismissedFindingIds), [reviewResult, dismissedFindingIds]);
  const dismissedCount = Object.keys(dismissedFindingIds).length;
  const running = reviewStatus === "running";

  useEffect(() => {
    if (chatMessages.length > 0) chatEndRef.current?.scrollIntoView({ block: "end" });
  }, [chatMessages]);

  const send = async () => {
    const text = draft.trim();
    if (!text || !repo || chatStreaming) return;
    setDraft("");
    await useAiStore.getState().sendFollowup(repo, text);
  };

  const filterOptions: Array<{ id: SeverityFilter; label: string; count: number }> = [
    { id: "all", label: "All", count: counts.error + counts.warning + counts.info },
    { id: "error", label: "Error", count: counts.error },
    { id: "warning", label: "Warning", count: counts.warning },
    { id: "info", label: "Info", count: counts.info },
  ];

  return <aside aria-label="AI Review" className="flex h-full min-h-0 flex-col border-l border-line bg-chrome">
    <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-1 border-b border-line px-2.5 py-1">
      <ShieldCheck size={14} className="shrink-0 text-muted" aria-hidden="true" />
      <h2 className="shrink-0 whitespace-nowrap text-ui font-medium leading-snug text-primary">AI Review</h2>
      {profiles.length > 0 && <Select
        className="ml-1 min-w-20 flex-1"
        aria-label="Review model"
        value={reviewProfileOverrideId ?? config?.preferences.defaultReviewProfileId ?? ""}
        onChange={(event) => useAiStore.getState().setReviewProfileOverride(event.target.value || null)}
      >
        <option value="">Auto</option>
        {profiles.map((profile) => <option key={profile.id} value={profile.id}>{profileLabel(profile)}</option>)}
      </Select>}
      <div className="ml-auto flex shrink-0 items-center gap-0.5">
        <IconButton
          label={running ? "Stop review" : "Re-review"}
          size="sm"
          disabled={!repo || (!running && open.total === 0 && !reviewResult && profiles.length === 0)}
          onClick={() => {
            if (running) void useAiStore.getState().cancelReview();
            else if (repo) void useAiStore.getState().runReview(repo, { force: true });
          }}
        >
          {running ? <Square size={12} /> : <Sparkles size={13} />}
        </IconButton>
        <IconButton label="Clear review" size="sm" disabled={!reviewResult && !reviewError} onClick={() => useAiStore.getState().clearReview()}><Trash2 size={13} /></IconButton>
        <IconButton label="Close AI Review panel" size="sm" onClick={() => setAiReviewVisible(false)}><X size={13} /></IconButton>
      </div>
    </div>

    {profiles.length === 0
      ? <EmptyStatePanel />
      : <>
        <div className="shrink-0 space-y-1.5 border-b border-line px-2.5 py-2">
          {running && <div className="space-y-1.5">
            <div className="flex items-center gap-1.5 text-[13px] text-secondary">
              <LoaderCircle size={13} className="animate-spin" aria-hidden="true" />
              <span>Analyzing selected changes…</span>
              <span className="ml-auto font-mono text-[11px] text-muted">{reviewStreamingChars} chars</span>
            </div>
            <div className="h-0.5 overflow-hidden rounded-full bg-hover">
              <div className="h-full w-1/3 animate-pulse rounded-full bg-accent" />
            </div>
            <Button size="xs" variant="secondary" onClick={() => void useAiStore.getState().cancelReview()}><Square size={10} /> Stop</Button>
          </div>}

          {reviewError && !running && <div className="space-y-1.5 rounded-md border border-danger/30 bg-danger/10 p-2">
            <div className="flex items-start gap-1.5 text-[13px] text-danger"><AlertTriangle size={13} className="mt-0.5 shrink-0" /><span className="min-w-0">{reviewError.message}</span></div>
            <div className="flex gap-1.5">
              <Button size="xs" variant="secondary" onClick={() => { if (repo) void useAiStore.getState().runReview(repo, { force: true }); }}>Retry</Button>
              {reviewError.code === "AI_AUTH_FAILED" && <Button size="xs" variant="secondary" onClick={() => useSettingsStore.getState().openSettings("ai")}>Open AI Settings</Button>}
            </div>
          </div>}

          {reviewResult && !running && <>
            <div className="flex items-center gap-1.5">
              <Badge tone={VERDICT_TONE[reviewResult.verdict]}>{VERDICT_LABEL[reviewResult.verdict]}</Badge>
              <span className="min-w-0 flex-1 truncate text-[13px] text-secondary" title={reviewResult.summary}>{reviewResult.summary}</span>
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted">
              <span title={[
                ...reviewResult.diffStats.skippedFiles.map((file) => `${file.path} (skipped: ${file.reason})`),
                ...reviewResult.diffStats.truncatedFiles.map((path) => `${path} (truncated)`),
              ].join("\n") || undefined}>
                {reviewResult.diffStats.includedFiles}/{reviewResult.diffStats.totalFiles} files
                {reviewResult.diffStats.skippedFiles.length > 0 ? ` · ${reviewResult.diffStats.skippedFiles.length} skipped` : ""}
                {reviewResult.diffStats.truncatedFiles.length > 0 ? ` · ${reviewResult.diffStats.truncatedFiles.length} truncated` : ""}
              </span>
              <span>·</span>
              <span>{reviewResult.profileName}</span>
              <span>·</span>
              <span>{reviewResult.latencyMs} ms</span>
            </div>
            {reviewStale && <div className="flex items-center gap-1.5 rounded-md border border-warning/30 bg-warning/10 px-2 py-1 text-[11px] text-warning">
              <span className="min-w-0 flex-1">Changes updated since last review</span>
              <button type="button" className="shrink-0 font-medium hover:underline" onClick={() => { if (repo) void useAiStore.getState().runReview(repo, { force: true }); }}>Re-review</button>
            </div>}
            <div className="flex flex-wrap items-center gap-1">
              {filterOptions.map((option) => <button
                key={option.id}
                type="button"
                aria-pressed={severityFilter === option.id}
                onClick={() => useAiStore.getState().setSeverityFilter(option.id)}
                className={`rounded-full border px-2 py-0.5 text-[11px] leading-4 transition-colors duration-150 ${
                  severityFilter === option.id
                    ? "border-accent/40 bg-accent/15 text-accent-text"
                    : "border-line bg-transparent text-muted hover:bg-hover hover:text-secondary"
                }`}
              >{option.label}{option.id !== "all" && option.count > 0 ? ` (${option.count})` : ""}</button>)}
              {dismissedCount > 0 && <button
                type="button"
                onClick={() => useAiStore.getState().setShowDismissed(!showDismissed)}
                className="ml-auto text-[11px] text-muted transition-colors duration-150 hover:text-secondary"
              >{showDismissed ? "Hide" : "Show"} dismissed ({dismissedCount})</button>}
            </div>
          </>}

          {!reviewResult && !reviewError && !running && <p className="text-[13px] leading-5 text-muted">Run a review to inspect the selected changes before committing.</p>}
        </div>

        <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto px-2.5 py-2">
          {reviewResult?.rawMarkdown && <div className="space-y-1.5">
            <div className="rounded-md border border-warning/30 bg-warning/10 px-2 py-1 text-[11px] text-warning">Rendered as plain review notes</div>
            <SimpleMarkdown content={reviewResult.rawMarkdown} />
          </div>}
          {findings.map((finding) => <FindingCard key={finding.id} finding={finding} dismissed={Boolean(dismissedFindingIds[finding.id])} />)}
          {reviewResult && !reviewResult.rawMarkdown && findings.length === 0 && <p className="px-1 py-2 text-[13px] text-muted">
            {open.total === 0 ? "No issues found in the selected changes." : "No findings match this filter."}
          </p>}
        </div>

        {reviewResult?.sessionId && <div className="shrink-0 border-t border-line">
          <div className="flex items-center gap-1 px-2.5 pt-1.5 text-[11px] font-medium text-secondary">
            <ChevronDown size={11} aria-hidden="true" /> Follow-up
            {chatMessages.length > 0 && <button
              type="button"
              onClick={() => useAiStore.getState().clearFollowup()}
              className="ml-auto text-muted transition-colors duration-150 hover:text-secondary"
            >Clear chat</button>}
          </div>
          <div className="max-h-44 min-h-0 overflow-y-auto px-2.5 py-1.5">
            {chatMessages.length === 0
              ? <p className="text-[11px] text-muted">Ask about this review, e.g. “How do I fix the first issue?”</p>
              : <div className="space-y-1.5">{chatMessages.map((message) => message.role === "user"
                ? <div key={message.id} className="rounded-md bg-hover px-2 py-1.5 text-[13px] text-primary">{message.content}</div>
                : <div key={message.id} className="rounded-md border border-line bg-panel px-2 py-1.5">
                  <SimpleMarkdown content={message.content || (message.streaming ? "…" : "")} />
                </div>)}
                <div ref={chatEndRef} />
              </div>}
          </div>
          <div className="flex items-end gap-1 px-2.5 pb-2">
            <textarea
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
                event.preventDefault();
                void send();
              }}
              rows={1}
              placeholder="Ask a follow-up…"
              aria-label="Follow-up question"
              className="max-h-24 min-h-7 flex-1 resize-none rounded-md border border-line-strong bg-input px-2 py-1 text-[13px] text-primary outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-muted focus:border-accent focus:ring-2 focus:ring-accent/20"
            />
            {chatStreaming
              ? <IconButton label="Stop answer" size="sm" onClick={() => void useAiStore.getState().cancelFollowup()}><Square size={12} /></IconButton>
              : <IconButton label="Send follow-up" size="sm" disabled={!draft.trim()} onClick={() => void send()}><Send size={12} /></IconButton>}
          </div>
        </div>}
      </>}
  </aside>;
}
