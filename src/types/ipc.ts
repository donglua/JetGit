export type RepoState = "normal" | "merging" | "rebasing" | "cherryPicking" | "reverting";
export type ResetMode = "soft" | "mixed" | "hard";
export type FileChangeKind = "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflicted";

export interface FileChange {
  path: string;
  oldPath: string | null;
  kind: FileChangeKind;
  indexStatus: string;
  worktreeStatus: string;
  conflictCode: string | null;
}

export interface RepoStatus {
  isGitRepo: boolean;
  repoRoot: string;
  branch: string | null;
  headOid: string | null;
  isUnbornHead: boolean;
  isDetached: boolean;
  upstream: string | null;
  ahead: number;
  behind: number;
  state: RepoState;
  changes: FileChange[];
  untracked: FileChange[];
  conflicts: FileChange[];
}

export interface DirEntry {
  name: string;
  relPath: string;
  isDir: boolean;
  isIgnored: boolean;
  isHidden: boolean;
}
export interface SearchMatchItem {
  path: string;
  lineNumber: number;
  column: number;
  matchLength: number;
  lineText: string;
}
export interface SearchFilesResponse {
  matches: SearchMatchItem[];
  truncated: boolean;
  filesSearched: number;
}

export type LineEnding = "lf" | "crlf";
export interface TextFileContent {
  relPath: string;
  content: string;
  mtimeMs: number;
  lineEnding: LineEnding;
  sizeBytes: number;
}

export type DiffLineTag = "equal" | "delete" | "insert";
export interface DiffLine {
  lineIndex: number;
  tag: DiffLineTag;
  oldLine: number | null;
  newLine: number | null;
  text: string;
}
export interface DiffHunk {
  id: number;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: DiffLine[];
}
export type FileDiffKind = "text" | "image" | "binary" | "tooLarge" | "invalidUtf8";
export interface FileDiff {
  path: string;
  oldPath: string | null;
  kind: FileDiffKind;
  baseContent: string | null;
  modifiedContent: string | null;
  baseImageUrl: string | null;
  modifiedImageUrl: string | null;
  baseSize: number;
  modifiedSize: number;
  hunks: DiffHunk[];
  modifiedMtimeMs: number | null;
  isReadOnly: boolean;
}

export type FileSelectionMode = "full" | { partial: { selectedLineIndices: number[] } };
export interface FileCommitSelection {
  path: string;
  oldPath: string | null;
  mode: FileSelectionMode;
}
export interface CommitRequest {
  message: string;
  amend: boolean;
  selections: FileCommitSelection[];
}
export interface CommitResult {
  commitHash: string;
  summary: string;
  pushOutput?: string | null;
  pushError?: string | null;
}

export interface BranchInfo {
  name: string;
  isCurrent: boolean;
  isRemote: boolean;
  upstream: string | null;
  ahead: number;
  behind: number;
  lastCommitSubject: string;
}
export interface TagInfo {
  name: string;
  targetOid: string;
  isAnnotated: boolean;
  message: string | null;
  taggerDate: string | null;
}
export interface PushPreview {
  branch: string;
  remote: string;
  remoteBranch: string;
  hasUpstream: boolean;
  ahead: number;
  behind: number;
  commits: CommitLogItem[];
}
export interface BranchCompareResult {
  baseRef: string;
  targetRef: string;
  mergeBase: string;
  ahead: number;
  behind: number;
  commitsAhead: CommitLogItem[];
  commitsBehind: CommitLogItem[];
  files: CommitFileChange[];
}
export interface SyncResult { stdout: string; stderr: string }

export interface CommitLogItem {
  hash: string;
  shortHash: string;
  parents: string[];
  authorName: string;
  authorEmail: string;
  timestamp: number;
  refs: string[];
  subject: string;
}
export interface CommitFileChange { path: string; oldPath: string | null; status: string }
export interface StashEntry {
  index: number;
  reference: string;
  hash: string;
  branch: string;
  message: string;
  timestamp: number;
}
export interface StashDetail {
  index: number;
  reference: string;
  hash: string;
  message: string;
  timestamp: number;
  files: CommitFileChange[];
}
export interface BlameLine {
  lineNumber: number;
  hash: string;
  shortHash: string;
  author: string;
  authorMail: string;
  authorTime: number;
  summary: string;
  isUncommitted: boolean;
}
export interface CommitDetail {
  hash: string;
  parents: string[];
  authorName: string;
  authorEmail: string;
  timestamp: number;
  fullMessage: string;
  files: CommitFileChange[];
  totalFiles?: number;
  filesTruncated?: boolean;
}

export type MergeRegion =
  | { resolved: { text: string } }
  | { conflict: {
      id: number;
      base: string;
      ours: string;
      theirs: string;
      oursStartLine: number;
      oursEndLine: number;
      theirsStartLine: number;
      theirsEndLine: number;
    } };
export interface MergeConflictData {
  path: string;
  base: string;
  ours: string;
  theirs: string;
  regions: MergeRegion[];
}

export interface AppErrorPayload {
  code: string;
  message: string;
  stderr?: string;
}
export interface RepoChangedEvent {
  fsChanged: boolean;
  gitChanged: boolean;
  paths: string[];
}

/** Fires when the backend symbol index changed, so cached jumps can be dropped. */
export interface SymbolsChangedEvent {
  repoPath: string;
}

/**
 * One definition site reported by the tree-sitter index. `line` and `colUtf16`
 * are both 0-based and use CodeMirror's own units, so they can be fed to
 * `EditorState.doc.line()` without any conversion.
 */
export interface SymbolLocation {
  filePath: string;
  name: string;
  kind: string;
  isDefinition: boolean;
  line: number;
  colUtf16: number;
  endColUtf16: number;
  preview: string;
}

export interface SymbolIndexStatus {
  ready: boolean;
  files: number;
  definitions: number;
}

export function asAppError(error: unknown): AppErrorPayload {
  if (typeof error === "object" && error !== null && "message" in error) {
    const value = error as Partial<AppErrorPayload>;
    return { code: value.code ?? "UNKNOWN", message: String(value.message), stderr: value.stderr };
  }
  return { code: "UNKNOWN", message: String(error) };
}

export interface WindowBootstrap {
  label: string;
  initialRepo: string | null;
  initialFile: string | null;
}
export interface RegisterWindowRepoResult {
  redirected: boolean;
}
export type WindowCloseReason = "window" | "quit";
export interface WindowCloseRequest {
  reason: WindowCloseReason;
}
export interface OpenRepoPayload {
  repoPath: string;
  filePath: string | null;
}
export interface OpenFilePayload {
  relPath: string;
}
export interface DragHoverPayload {
  active: boolean;
}
export interface CliStatus {
  supported: boolean;
  installed: boolean;
  installPath: string | null;
  inPath: boolean;
  pathHint: string | null;
}

/* ------------------------------------------------------------------ *
 * AI Commit / AI Review / Model configuration (spec 2026-12-07)
 * Every Rust DTO uses `#[serde(rename_all = "camelCase")]`; the field
 * names below must stay in sync with `src-tauri/src/ai/`.
 * ------------------------------------------------------------------ */

export type AiProviderKind = "openaiCompatible" | "anthropic" | "gemini";
export type CommitLanguage = "auto" | "zh" | "en";

export interface AiModelProfileView {
  id: string;
  name: string;
  provider: AiProviderKind;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  apiKeyPreview: string | null;
  temperature: number | null;
  maxTokens: number | null;
  timeoutSecs: number | null;
}

export type ApiKeyUpdate =
  | { mode: "keep" }
  | { mode: "set"; value: string }
  | { mode: "clear" };

export interface UpsertAiProfileInput {
  id?: string | null;
  name: string;
  provider: AiProviderKind;
  baseUrl: string;
  model: string;
  apiKey: ApiKeyUpdate;
  temperature?: number | null;
  maxTokens?: number | null;
  timeoutSecs?: number | null;
}

export interface AiPreferences {
  defaultCommitProfileId: string | null;
  defaultReviewProfileId: string | null;
  commitLanguage: CommitLanguage;
  conventionalCommits: boolean;
  includeRecentCommits: number;
  reviewBeforeCommit: boolean;
  customCommitInstructions: string;
  customReviewInstructions: string;
}

export interface AiConfigView {
  profiles: AiModelProfileView[];
  preferences: AiPreferences;
}

export interface AiTestResult {
  ok: boolean;
  latencyMs: number;
  model: string;
  message: string;
}

export type AiSkippedReason = "binary" | "image" | "lockfile" | "generated" | "tooLarge" | "budgetExceeded";
export interface AiSkippedFile {
  path: string;
  reason: AiSkippedReason;
}

export interface AiDiffStats {
  includedFiles: number;
  totalFiles: number;
  truncatedFiles: string[];
  skippedFiles: AiSkippedFile[];
  diffHash: string;
  charCount: number;
}

export type ReviewVerdict = "pass" | "warning" | "highRisk";
export type ReviewSeverity = "error" | "warning" | "info";
export type ReviewCategory = "bug" | "security" | "performance" | "logic" | "style";

export interface ReviewFinding {
  id: string;
  severity: ReviewSeverity;
  category: ReviewCategory;
  title: string;
  file: string;
  line: number | null;
  endLine: number | null;
  explanation: string;
  suggestion: string | null;
  codeSnippet: string | null;
}

export interface AiReviewResult {
  sessionId: string;
  verdict: ReviewVerdict;
  summary: string;
  findings: ReviewFinding[];
  /** Only non-null when the model reply could not be parsed as JSON. */
  rawMarkdown: string | null;
  diffStats: AiDiffStats;
  profileName: string;
  model: string;
  latencyMs: number;
}

export interface AiUsage {
  promptTokens: number | null;
  completionTokens: number | null;
}

export interface AiCommitRequest {
  requestId: string;
  profileId?: string | null;
  selections: FileCommitSelection[];
  amend: boolean;
}

export type AiReviewRequest = AiCommitRequest;

export interface AiReviewChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface AiReviewChatRequest {
  requestId: string;
  sessionId: string;
  profileId?: string | null;
  history: AiReviewChatMessage[];
  message: string;
}

export type AiStreamEvent =
  | { event: "meta"; data: { requestId: string; profileName: string; model: string; diffStats?: AiDiffStats } }
  | { event: "delta"; data: { requestId: string; text: string } }
  | { event: "done"; data: { requestId: string; text: string; review?: AiReviewResult; usage?: AiUsage; latencyMs: number } }
  | { event: "error"; data: { requestId: string; code: string; message: string } };
