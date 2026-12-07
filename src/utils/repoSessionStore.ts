import type { WorkbenchTab, WorkbenchTabType } from "../stores/editorStore";
import type { SidebarMode } from "../stores/workspaceStore";
import { isBoolean, isNumber, isRecord, readJson, writeJson } from "./persist";

export interface PersistedTab {
  type: WorkbenchTabType;
  path: string;
  title: string;
  oldPath?: string | null;
  commitHash?: string;
  stashRef?: string;
  baseRef?: string;
  targetRef?: string;
}
export interface RepoSessionSnapshot {
  repoPath: string;
  updatedAt: number;
  tabs: PersistedTab[];
  recentTabs?: PersistedTab[];
  activeTabId: string | null;
  previewTabId: string | null;
  expandedDirs: string[];
  showIgnored: boolean;
  sidebarMode: SidebarMode;
  sidebarVisible: boolean;
  logVisible: boolean;
}

const STORAGE_KEY = "jetgit.repoSessions.v1";
export const MAX_STORED_SESSIONS = 20;
// `merge` tabs are live conflict state and are never persisted.
const PERSISTED_TAB_TYPES: readonly string[] = ["source", "working-diff", "commit-diff", "stash-diff", "compare", "range-diff"];

/**
 * Normalizes a repository path into a stable session key: forward slashes,
 * no duplicate separators, no trailing slash except for `/` and drive roots.
 */
export function normalizePathKey(path: string): string {
  const slashed = path.trim().replace(/\\/g, "/").replace(/\/{2,}/g, "/");
  if (/^[a-zA-Z]:(?:\/)?$/.test(slashed)) return `${slashed.slice(0, 2)}/`;
  return slashed.length > 1 ? slashed.replace(/\/+$/, "") : slashed;
}

type SerializableTab = Pick<
  WorkbenchTab,
  "type" | "path" | "title" | "oldPath" | "commitHash" | "stashRef" | "baseRef" | "targetRef"
>;

/**
 * Strips a workbench tab down to its persisted shape, dropping volatile fields
 * (`mtimeMs`, `revealLine`) and live-only conflict tabs.
 */
export function serializeSessionTabs(tabs: readonly SerializableTab[]): PersistedTab[] {
  const persisted: PersistedTab[] = [];
  for (const tab of tabs) {
    if (!PERSISTED_TAB_TYPES.includes(tab.type)) continue;
    const entry: PersistedTab = { type: tab.type, path: tab.path, title: tab.title };
    if (tab.oldPath !== undefined) entry.oldPath = tab.oldPath;
    if (tab.commitHash !== undefined) entry.commitHash = tab.commitHash;
    if (tab.stashRef !== undefined) entry.stashRef = tab.stashRef;
    if (tab.baseRef !== undefined) entry.baseRef = tab.baseRef;
    if (tab.targetRef !== undefined) entry.targetRef = tab.targetRef;
    persisted.push(entry);
  }
  return persisted;
}

/**
 * Reads the persisted session for a repository, or `null` when none exists.
 */
export function loadRepoSession(repoPath: string): RepoSessionSnapshot | null {
  return readStore()[normalizePathKey(repoPath)] ?? null;
}

/**
 * Persists a repository session and evicts the least recently saved ones.
 */
export function saveRepoSession(snapshot: RepoSessionSnapshot): void {
  const key = normalizePathKey(snapshot.repoPath);
  if (!key) return;
  const store = readStore();
  store[key] = snapshot;
  const trimmed = Object.entries(store)
    .sort(([, left], [, right]) => right.updatedAt - left.updatedAt)
    .slice(0, MAX_STORED_SESSIONS);
  writeJson(STORAGE_KEY, Object.fromEntries(trimmed));
}

function readStore(): Record<string, RepoSessionSnapshot> {
  const raw = readJson<Record<string, unknown>>(STORAGE_KEY, {}, isRecord);
  const store: Record<string, RepoSessionSnapshot> = {};
  for (const [key, value] of Object.entries(raw)) {
    const snapshot = parseSnapshot(value);
    if (snapshot) store[key] = snapshot;
  }
  return store;
}

function parseSnapshot(value: unknown): RepoSessionSnapshot | null {
  if (!isRecord(value) || typeof value.repoPath !== "string" || !Array.isArray(value.tabs)) return null;
  const parsed: RepoSessionSnapshot = {
    repoPath: value.repoPath,
    updatedAt: isNumber(value.updatedAt) ? value.updatedAt : 0,
    tabs: value.tabs.map(parseTab).filter((tab): tab is PersistedTab => tab !== null),
    activeTabId: typeof value.activeTabId === "string" ? value.activeTabId : null,
    previewTabId: typeof value.previewTabId === "string" ? value.previewTabId : null,
    expandedDirs: Array.isArray(value.expandedDirs) ? value.expandedDirs.filter((dir): dir is string => typeof dir === "string") : [],
    showIgnored: isBoolean(value.showIgnored) ? value.showIgnored : false,
    sidebarMode: isSidebarMode(value.sidebarMode) ? value.sidebarMode : "project",
    sidebarVisible: isBoolean(value.sidebarVisible) ? value.sidebarVisible : true,
    logVisible: isBoolean(value.logVisible) ? value.logVisible : false,
  };
  if (Array.isArray(value.recentTabs)) {
    parsed.recentTabs = value.recentTabs.map(parseTab).filter((tab): tab is PersistedTab => tab !== null);
  }
  return parsed;
}

function parseTab(value: unknown): PersistedTab | null {
  if (!isRecord(value) || typeof value.type !== "string" || !PERSISTED_TAB_TYPES.includes(value.type)) return null;
  if (typeof value.path !== "string" || typeof value.title !== "string") return null;
  const tab: PersistedTab = { type: value.type as WorkbenchTabType, path: value.path, title: value.title };
  if (typeof value.oldPath === "string" || value.oldPath === null) tab.oldPath = value.oldPath;
  if (typeof value.commitHash === "string") tab.commitHash = value.commitHash;
  if (typeof value.stashRef === "string") tab.stashRef = value.stashRef;
  if (typeof value.baseRef === "string") tab.baseRef = value.baseRef;
  if (typeof value.targetRef === "string") tab.targetRef = value.targetRef;
  return tab;
}

function isSidebarMode(value: unknown): value is SidebarMode {
  return value === "project" || value === "commit" || value === "stash";
}
