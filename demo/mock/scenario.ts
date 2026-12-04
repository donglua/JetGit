/**
 * Fixture-backed stand-in for the Tauri commands in `src/api/tauri.ts`.
 *
 * `demo/fixtures/scenario.json` is produced by `demo/build-fixture.mjs` from the
 * real JetGit repository using real `git` commands, so the UI renders genuine
 * project data: actual files, actual commit history, actual diffs and blame.
 */
import scenario from "../fixtures/scenario.json";
import type {
  BlameLine, BranchInfo, CommitDetail, CommitLogItem, DirEntry, FileDiff, RepoStatus,
  SearchFilesResponse, StashEntry, TagInfo, TextFileContent,
} from "../../src/types/ipc";

type Fixture = {
  repoPath: string;
  status: RepoStatus;
  logItems: CommitLogItem[];
  commitDetails: Record<string, CommitDetail>;
  workingDiffs: Record<string, FileDiff>;
  commitDiffs: Record<string, FileDiff>;
  branches: BranchInfo[];
  tags: TagInfo[];
  directories: Record<string, DirEntry[]>;
  repoFiles: string[];
  blamePath: string;
  blameLines: BlameLine[];
  fileContents: Record<string, TextFileContent & { relPath: string }>;
  recentMessages: string[];
  lastCommitMessage: string;
};

const data = scenario as unknown as Fixture;

export const REPO_PATH = data.repoPath;

export const status: RepoStatus = data.status;
export const logItems: CommitLogItem[] = data.logItems;
export const branches: BranchInfo[] = data.branches;
export const tags: TagInfo[] = data.tags;
export const recentMessages: string[] = data.recentMessages;
export const lastCommitMessage: string = data.lastCommitMessage;
export const stashes: StashEntry[] = [];

export function listDirectory(relDir: string): DirEntry[] {
  return data.directories[relDir] ?? [];
}

export function allFiles(): string[] {
  return data.repoFiles;
}

export function readTextFile(relPath: string): TextFileContent | null {
  return data.fileContents[relPath] ?? null;
}

export function workingDiff(path: string): FileDiff | null {
  return data.workingDiffs[path] ?? null;
}

export function commitDiff(hash: string, path: string): FileDiff | null {
  return data.commitDiffs[`${hash}:${path}`] ?? null;
}

export function commitDetail(hash: string): CommitDetail | null {
  if (data.commitDetails[hash]) return data.commitDetails[hash]!;
  const match = data.logItems.find((item) => item.hash.startsWith(hash));
  return match ? data.commitDetails[match.hash] ?? null : null;
}

export function blameFor(path: string): BlameLine[] {
  return path === data.blamePath ? data.blameLines : [];
}

/** Literal, case-insensitive line search over the fixture's file contents. */
export function searchInFiles(query: string, caseSensitive = false, filePattern: string | null = null, maxResults = 200): SearchFilesResponse {
  const matches: SearchFilesResponse["matches"] = [];
  if (!query) return { matches, truncated: false, filesSearched: 0 };
  const needle = caseSensitive ? query : query.toLowerCase();
  let filesSearched = 0;
  for (const [path, file] of Object.entries(data.fileContents)) {
    if (filePattern && !path.endsWith(filePattern)) continue;
    filesSearched += 1;
    const lines = file.content.split("\n");
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index]!;
      const haystack = caseSensitive ? line : line.toLowerCase();
      const column = haystack.indexOf(needle);
      if (column < 0) continue;
      matches.push({ path, lineNumber: index + 1, column: column + 1, matchLength: query.length, lineText: line.trim() });
      if (matches.length >= maxResults) return { matches, truncated: true, filesSearched };
    }
  }
  return { matches, truncated: false, filesSearched };
}

/** The file the hero screenshot opens its diff on. */
export const HERO_DIFF_PATH = "src/features/git-log/GitLogDrawer.tsx";

/** Commit whose detail pane the hero screenshot shows. */
export const HERO_COMMIT = data.logItems[0]?.hash ?? "";
