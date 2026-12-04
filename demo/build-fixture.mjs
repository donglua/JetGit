#!/usr/bin/env node
/**
 * Builds `demo/fixtures/scenario.json` from the **real** JetGit repository.
 *
 * A throwaway clone is created, a small in-progress change is committed on a
 * feature branch, a few more edits are left in the working tree, and the
 * resulting state is read back with the same `git` commands the Rust backend
 * uses (`status --porcelain=v2 -z`, `log`, `diff`, `blame`, ...). Nothing is
 * written to the developer's checkout, and every path recorded in the fixture
 * is rewritten from the clone path to `REPO_PATH` so the capture shows the
 * project by its real name.
 *
 *   node demo/build-fixture.mjs [--repo .] [--out demo/fixtures/scenario.json]
 */
import { execFileSync } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const sourceRepo = path.resolve(root, arg("repo", "."));
const outFile = path.resolve(root, arg("out", "demo/fixtures/scenario.json"));

/** Path shown in the screenshots. */
const DISPLAY_REPO = "/Users/you/Projects/JetGit";
const BRANCH = "feat/log-pagination-meta";
/** File the annotation screenshot opens. */
const BLAME_PATH = "src/stores/workspaceStore.ts";
const FEATURE_TITLE = "feat: type the log page metadata";

let cloneDir = "";
let bareDir = "";

function git(args, options = {}) {
  return execFileSync("git", args, {
    cwd: cloneDir,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
}

/** Rewrites the temporary clone path to the display path. */
function display(value) {
  if (typeof value === "string") return value.split(cloneDir).join(DISPLAY_REPO);
  if (Array.isArray(value)) return value.map(display);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, display(item)]));
  }
  return value;
}

function readText(relPath) {
  return readFile(path.join(cloneDir, relPath), "utf8");
}

async function exists(relPath) {
  try {
    await access(path.join(cloneDir, relPath));
    return true;
  } catch {
    return false;
  }
}

async function writeText(relPath, content) {
  const target = path.join(cloneDir, relPath);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content, "utf8");
}

// ---------------------------------------------------------------------------
// Porcelain v2 parsing — mirrors src-tauri/src/git/status.rs.
// ---------------------------------------------------------------------------
function parseStatus(raw) {
  const parsed = {
    isGitRepo: true, repoRoot: DISPLAY_REPO, branch: null, headOid: null,
    isUnbornHead: false, isDetached: false, upstream: null,
    ahead: 0, behind: 0, state: "normal", changes: [], untracked: [], conflicts: [],
  };
  const kindFor = (xy, oldPath) => {
    const indexStatus = xy[0];
    const worktreeStatus = xy[1];
    if (xy === "R" || xy[1] === "R" || oldPath) return "renamed";
    if (indexStatus === "A" || worktreeStatus === "A") return "added";
    if (indexStatus === "D" || worktreeStatus === "D") return "deleted";
    return "modified";
  };
  const records = raw.split("\0").filter(Boolean);
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (record.startsWith("# branch.oid ")) {
      const value = record.slice("# branch.oid ".length);
      if (value === "(initial)") parsed.isUnbornHead = true;
      else parsed.headOid = value;
    } else if (record.startsWith("# branch.head ")) {
      const value = record.slice("# branch.head ".length);
      if (value === "(detached)") parsed.isDetached = true;
      else parsed.branch = value;
    } else if (record.startsWith("# branch.upstream ")) {
      parsed.upstream = record.slice("# branch.upstream ".length);
    } else if (record.startsWith("# branch.ab ")) {
      for (const part of record.slice("# branch.ab ".length).split(/\s+/)) {
        if (part.startsWith("+")) parsed.ahead = Number(part.slice(1)) || 0;
        if (part.startsWith("-")) parsed.behind = Number(part.slice(1)) || 0;
      }
    } else if (record.startsWith("1 ")) {
      const fields = record.split(" ");
      const xy = fields[1];
      parsed.changes.push({ path: fields.slice(8).join(" "), oldPath: null, kind: kindFor(xy), indexStatus: xy[0], worktreeStatus: xy[1], conflictCode: null });
    } else if (record.startsWith("2 ")) {
      const fields = record.split(" ");
      const xy = fields[1];
      const oldPath = records[++index];
      parsed.changes.push({ path: fields.slice(9).join(" "), oldPath, kind: kindFor(xy, oldPath), indexStatus: xy[0], worktreeStatus: xy[1], conflictCode: null });
    } else if (record.startsWith("u ")) {
      const fields = record.split(" ");
      const xy = fields[1];
      parsed.conflicts.push({ path: fields.slice(10).join(" "), oldPath: null, kind: "conflicted", indexStatus: xy[0], worktreeStatus: xy[1], conflictCode: xy });
    } else if (record.startsWith("? ")) {
      parsed.untracked.push({ path: record.slice(2), oldPath: null, kind: "untracked", indexStatus: "?", worktreeStatus: "?", conflictCode: null });
    }
  }
  return parsed;
}

// ---------------------------------------------------------------------------
// Diff parsing — mirrors src-tauri/src/git/diff.rs (`similar::grouped_ops(3)`
// with the flattened `lineIndex` invariant).
// ---------------------------------------------------------------------------
function splitLines(text) {
  if (!text) return [];
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function diffOps(base, modified) {
  const rows = base.length;
  const columns = modified.length;
  const lcs = Array.from({ length: rows + 1 }, () => new Array(columns + 1).fill(0));
  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = columns - 1; j >= 0; j -= 1) {
      lcs[i][j] = base[i] === modified[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const ops = [];
  const push = (tag, oldStart, newStart) => {
    const last = ops[ops.length - 1];
    if (last && last.tag === tag
      && last.oldStart + (tag === "insert" ? 0 : last.length) === oldStart
      && last.newStart + (tag === "delete" ? 0 : last.length) === newStart) {
      last.length += 1;
      return;
    }
    ops.push({ tag, oldStart, newStart, length: 1 });
  };
  let i = 0;
  let j = 0;
  while (i < rows && j < columns) {
    if (base[i] === modified[j]) { push("equal", i, j); i += 1; j += 1; continue; }
    if (lcs[i + 1][j] >= lcs[i][j + 1]) { push("delete", i, j); i += 1; continue; }
    push("insert", i, j); j += 1;
  }
  while (i < rows) { push("delete", i, j); i += 1; }
  while (j < columns) { push("insert", i, j); j += 1; }
  return ops;
}

function computeHunks(base, modified, context = 3) {
  const baseLines = splitLines(base);
  const modifiedLines = splitLines(modified);
  const changes = [];
  for (const op of diffOps(baseLines, modifiedLines)) {
    for (let offset = 0; offset < op.length; offset += 1) {
      const text = op.tag === "insert" ? modifiedLines[op.newStart + offset] : baseLines[op.oldStart + offset];
      changes.push({
        lineIndex: changes.length,
        tag: op.tag,
        oldLine: op.tag === "insert" ? null : op.oldStart + offset + 1,
        newLine: op.tag === "delete" ? null : op.newStart + offset + 1,
        text: `${text}\n`,
      });
    }
  }
  const blocks = [];
  for (let index = 0; index < changes.length; index += 1) {
    if (changes[index].tag === "equal") continue;
    const last = blocks[blocks.length - 1];
    if (last && last[1] === index - 1) last[1] = index;
    else blocks.push([index, index]);
  }
  if (!blocks.length) return [];
  const merged = [];
  for (const block of blocks) {
    const last = merged[merged.length - 1];
    if (last && block[0] - last[1] - 1 <= context * 2) last[1] = block[1];
    else merged.push([...block]);
  }
  return merged.map((block, id) => {
    const start = Math.max(0, block[0] - context);
    const end = Math.min(changes.length - 1, block[1] + context);
    const lines = changes.slice(start, end + 1).map((line) => ({ ...line }));
    const oldNumbers = lines.filter((line) => line.oldLine !== null);
    const newNumbers = lines.filter((line) => line.newLine !== null);
    return {
      id,
      oldStart: oldNumbers[0]?.oldLine ?? 0,
      oldCount: oldNumbers.length,
      newStart: newNumbers[0]?.newLine ?? 0,
      newCount: newNumbers.length,
      lines,
    };
  });
}

function textDiff(relPath, base, modified, { renamedFrom = null, readOnly = false } = {}) {
  return {
    path: relPath,
    oldPath: renamedFrom,
    kind: "text",
    baseContent: base,
    modifiedContent: modified,
    baseImageUrl: null,
    modifiedImageUrl: null,
    baseSize: Buffer.byteLength(base),
    modifiedSize: Buffer.byteLength(modified),
    hunks: computeHunks(base, modified),
    modifiedMtimeMs: readOnly ? null : Date.now() - 18 * 60_000,
    isReadOnly: readOnly,
  };
}

// ---------------------------------------------------------------------------
// The in-progress work this fixture depicts.
//
// One commit on the feature branch, then more edits left uncommitted: a new
// source file, a new stylesheet, and follow-up edits to two touched files.
// ---------------------------------------------------------------------------
async function createWorkingState() {
  const ipcPath = "src/types/ipc.ts";
  const original = await readText(ipcPath);

  // -- Committed on the branch: a typed page envelope for the Git Log.
  const committed = original.replace(
    "export interface CommitLogItem {",
    `/** One page of history, so the drawer knows whether to keep scrolling. */
export interface CommitLogPage {
  items: CommitLogItem[];
  hasMore: boolean;
  /** Cursor to pass as \`skip\` when requesting the next page. */
  nextSkip: number;
}

export interface CommitLogItem {`,
  );
  await writeText(ipcPath, committed);
  git(["add", "-A"]);
  git(["commit", "-m", `${FEATURE_TITLE}\n\nThe drawer inferred \"has more\" from a full page of commits, which breaks as\nsoon as the page size changes. Return an explicit envelope instead.`]);

  // -- Working tree: a byte-size pair and the range filter alongside it.
  const modified = committed
    .replace(
      `/** One page of history, so the drawer knows whether to keep scrolling. */`,
      `/** Inclusive byte range of a file, used by the binary diff card. */
export interface ByteRange {
  start: number;
  end: number;
}

/** One page of history, so the drawer knows whether to keep scrolling. */`,
    )
    .replace(
      `export interface CommitFileChange { path: string; oldPath: string | null; status: string }`,
      `/** Optional path filter applied to a history page. */
export interface LogPathFilter {
  path: string;
  /** Follow the file across renames (uses \`git log --follow\`). */
  follow: boolean;
}`
    )
;
  await writeText(ipcPath, modified);

  // New modules: the "Unversioned Files" group.
  await writeText(
    "src/utils/logPage.ts",
    `import type { CommitLogItem, CommitLogPage } from "../types/ipc";

/**
 * Folds a freshly fetched page into the items already on screen.
 *
 * Commit hashes are stable across pages, so a repeated boundary row is
 * dropped instead of rendering twice when history is rewritten mid-scroll.
 */
export function appendLogPage(
  current: CommitLogItem[],
  page: CommitLogPage,
): CommitLogItem[] {
  const seen = new Set(current.map((item) => item.hash));
  const next = page.items.filter((item) => !seen.has(item.hash));
  return next.length ? [...current, ...next] : current;
}

/** Cursor for the page after \`count\` loaded commits. */
export function nextSkipFor(count: number): number {
  return Math.max(0, count);
}
`,
  );
  await writeText(
    "src/utils/__tests__/logPage.test.ts",
    `import { describe, expect, it } from "vitest";
import { appendLogPage, nextSkipFor } from "../logPage";
import type { CommitLogItem, CommitLogPage } from "../../types/ipc";

const commit = (hash: string): CommitLogItem => ({
  hash,
  shortHash: hash.slice(0, 8),
  parents: [],
  authorName: "donglua",
  authorEmail: "dongluh@gmail.com",
  timestamp: 0,
  refs: [],
  subject: hash,
});

const page = (hashes: string[], hasMore = true): CommitLogPage => ({
  items: hashes.map(commit),
  hasMore,
  nextSkip: hashes.length,
});

describe("appendLogPage", () => {
  it("appends new commits after the loaded ones", () => {
    const merged = appendLogPage([commit("a")], page(["b", "c"]));
    expect(merged.map((item) => item.hash)).toEqual(["a", "b", "c"]);
  });

  it("drops a boundary row that was already on screen", () => {
    const merged = appendLogPage([commit("a"), commit("b")], page(["b"]));
    expect(merged).toHaveLength(2);
  });
});

describe("nextSkipFor", () => {
  it("never returns a negative cursor", () => {
    expect(nextSkipFor(-4)).toBe(0);
    expect(nextSkipFor(100)).toBe(100);
  });
});
`,
  );
  await writeText(
    "src/features/git-log/logDrawer.css",
    `.log-drawer {
  display: flex;
  min-height: 0;
  flex-direction: column;
  border-top: 1px solid var(--border-subtle);
  background: var(--surface-panel);
}

.log-drawer__filters {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 12px;
}
`,
  );

  // A deleted file so the change list shows every status.
  const removedPath = "src/test/memoryStorage.ts";
  if (await exists(removedPath)) await unlink(path.join(cloneDir, removedPath));
}

// ---------------------------------------------------------------------------
// Reading the resulting state back.
// ---------------------------------------------------------------------------
async function readScenario() {
  const status = parseStatus(git(["status", "--porcelain=v2", "-z", "--branch"]));
  const logFormat = "%H%x00%h%x00%P%x00%an%x00%ae%x00%at%x00%D%x00%s%x1e";
  const logRaw = git(["log", "--date-order", `--format=${logFormat}`, "-n", "60"]);
  const logItems = logRaw
    .split("\x1e")
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((chunk) => {
      const [hash, shortHash, parents, authorName, authorEmail, timestamp, refs, subject] = chunk.split("\x00");
      return {
        hash,
        shortHash,
        parents: parents ? parents.split(" ").filter(Boolean) : [],
        authorName,
        authorEmail,
        timestamp: Number(timestamp),
        refs: refs ? refs.split(", ").map((ref) => ref.trim()).filter(Boolean) : [],
        subject,
      };
    });

  const commitDetailFor = (hash) => {
    const filesRaw = git(["show", "--no-commit-id", "--name-status", "-r", "-M", "--format=", hash]);
    const files = filesRaw
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const parts = line.split("\t");
        const status = parts[0];
        return status.startsWith("R")
          ? { path: parts[2], oldPath: parts[1], status }
          : { path: parts[1], oldPath: null, status };
      });
    // Read the header and message separately: commit bodies may contain any byte.
    const meta = git(["show", "-s", "--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at", hash]).trim().split("\x1f");
    const fullMessage = git(["show", "-s", "--format=%B", hash]);
    const [fullHash, parents, authorName, authorEmail, timestamp] = meta;
    return {
      hash: fullHash,
      parents: parents ? parents.split(" ").filter(Boolean) : [],
      authorName,
      authorEmail,
      timestamp: Number(timestamp),
      fullMessage: fullMessage.replace(/\s+$/, ""),
      files,
    };
  };

  const commitDetails = Object.fromEntries(logItems.map((item) => [item.hash, commitDetailFor(item.hash)]));

  // Working-tree diffs for every tracked change.
  const workingDiffs = {};
  for (const change of status.changes) {
    const base = git(["show", `HEAD:${change.oldPath ?? change.path}`]);
    const modified = (await exists(change.path)) ? await readText(change.path) : "";
    workingDiffs[change.path] = textDiff(change.path, base, modified, { renamedFrom: change.oldPath });
  }

  // Commit diffs for the files the commit detail pane is likely to open:
  // the newest commits, first file only. Keeps the recording small.
  const commitDiffs = {};
  for (const item of logItems.slice(0, 3)) {
    const detail = commitDetails[item.hash];
    for (const file of detail.files.slice(0, 1)) {
      let base = "";
      try {
        base = git(["show", `${item.parents[0] ?? "4b825dc642cb6eb9a060e54bf8d69288fbee4904"}:${file.oldPath ?? file.path}`], { stdio: "pipe" });
      } catch {
        base = "";
      }
      let modified = "";
      try {
        modified = git(["show", `${item.hash}:${file.path}`], { stdio: "pipe" });
      } catch {
        modified = "";
      }
      if (file.status.startsWith("D")) modified = "";
      if (file.status.startsWith("A")) base = "";
      commitDiffs[`${item.hash}:${file.path}`] = textDiff(file.path, base, modified, { renamedFrom: file.oldPath, readOnly: true });
    }
  }

  // Branches and tags.
  const branchRaw = git(["branch", "--format=%(refname:short)%00%(HEAD)%00%(upstream:short)%00%(contents:subject)"]);
  const branches = branchRaw.split("\n").filter(Boolean).map((line) => {
    const [name, head, upstream, subject] = line.split("\x00");
    return {
      name,
      isCurrent: head === "*",
      isRemote: false,
      upstream: upstream || null,
      ahead: name === status.branch ? status.ahead : 0,
      behind: name === status.branch ? status.behind : 0,
      lastCommitSubject: subject,
    };
  });
  const remoteRaw = git(["branch", "-r", "--format=%(refname:short)%00%(contents:subject)"]);
  for (const line of remoteRaw.split("\n").filter(Boolean)) {
    const [name, subject] = line.split("\x00");
    // `origin/HEAD` renders as a bare remote name; skip it and the symref line.
    if (name.includes("HEAD ->") || !name.includes("/")) continue;
    branches.push({ name, isCurrent: false, isRemote: true, upstream: null, ahead: 0, behind: 0, lastCommitSubject: subject });
  }

  const tagRaw = git(["for-each-ref", "refs/tags", "--format=%(refname:short)%00%(objectname)%00%(objecttype)%00%(contents:subject)%00%(taggerdate:iso-strict)"]);
  const tags = tagRaw.split("\n").filter(Boolean).map((line) => {
    const [name, oid, type, message, taggerDate] = line.split("\x00");
    return { name, targetOid: oid, isAnnotated: type === "tag", message: message || null, taggerDate: taggerDate || null };
  });

  // File listing, as `list_repo_files` would return it.
  const repoFiles = git(["ls-files"]).split("\n").filter(Boolean);

  // Directory children, resolved from the tracked file list.
  const directoryChildren = {};
  for (const filePath of repoFiles) {
    const parts = filePath.split("/");
    for (let index = 0; index < parts.length; index += 1) {
      const parent = parts.slice(0, index).join("");
      const child = parts.slice(0, index + 1).join("/");
      const bucket = directoryChildren[parent] ?? (directoryChildren[parent] = []);
      if (!bucket.includes(child)) bucket.push(child);
    }
  }
  const isFile = new Set(repoFiles);
  const directories = Object.fromEntries(
    Object.entries(directoryChildren).map(([parent, children]) => [parent, children.map((child) => ({
      name: child.split("/").pop(),
      relPath: child,
      isDir: !isFile.has(child),
      isIgnored: false,
      isHidden: (child.split("/").pop() ?? "").startsWith("."),
    }))]),
  );

  // Blame for the file the screenshot opens.
  const blamePath = BLAME_PATH;
  const blameRaw = git(["blame", "--line-porcelain", "--", blamePath]);
  const blameLines = [];
  let pending = {};
  let lineNumber = 0;
  for (const line of blameRaw.split("\n")) {
    if (/^[0-9a-f]{40} /.test(line)) {
      const parts = line.split(" ");
      lineNumber = Number(parts[2]);
      pending = { hash: parts[0] };
    } else if (line.startsWith("author ")) {
      pending.author = line.slice(7);
    } else if (line.startsWith("author-mail ")) {
      pending.authorMail = line.slice(12).replace(/[<>]/g, "");
    } else if (line.startsWith("author-time ")) {
      pending.authorTime = Number(line.slice(12));
    } else if (line.startsWith("summary ")) {
      pending.summary = line.slice(8);
    } else if (line.startsWith("\t")) {
      blameLines.push({
        lineNumber,
        hash: pending.hash,
        shortHash: pending.hash.slice(0, 8),
        author: pending.author,
        authorMail: pending.authorMail,
        authorTime: pending.authorTime,
        summary: pending.summary,
        isUncommitted: /^0+$/.test(pending.hash),
      });
    }
  }

  // Only cache the files a scene actually opens. Everything else stays out of
  // the recording, which keeps the committed fixture small; `contentFor` falls
  // back to the git object store for any other path.
  const fileContents = {};
  for (const relPath of new Set([BLAME_PATH, ...Object.keys(workingDiffs), ...status.untracked.map((item) => item.path)])) {
    if (!(await exists(relPath))) continue;
    const content = await readText(relPath);
    fileContents[relPath] = {
      relPath,
      content,
      mtimeMs: Date.now() - 4 * 60_000,
      lineEnding: "lf",
      sizeBytes: Buffer.byteLength(content),
    };
  }

  return {
    generatedAt: new Date().toISOString(),
    repoPath: DISPLAY_REPO,
    status,
    logItems,
    commitDetails,
    workingDiffs,
    commitDiffs,
    branches,
    tags,
    directories,
    repoFiles,
    blamePath,
    blameLines,
    fileContents,
    recentMessages: logItems.slice(0, 12).map((item) => item.subject),
    lastCommitMessage: logItems[0]?.subject ?? "",
  };
}

async function main() {
  cloneDir = await mkdtemp(path.join(tmpdir(), "jetgit-fixture-"));
  try {
    execFileSync("git", ["clone", "--quiet", "--no-hardlinks", "--shared", sourceRepo, cloneDir], {
      stdio: "pipe",
      maxBuffer: 64 * 1024 * 1024,
    });
    git(["config", "user.name", "donglua"]);
    git(["config", "user.email", "dongluh@gmail.com"]);

    // Point `origin` at a scratch bare repo, so the branch really does track an
    // upstream and the ahead/behind counters are computed by git, not faked.
    bareDir = path.join(cloneDir, "..", `${path.basename(cloneDir)}-origin.git`);
    execFileSync("git", ["init", "--quiet", "--bare", bareDir], { stdio: "pipe" });
    git(["remote", "remove", "origin"]);
    git(["remote", "add", "origin", bareDir]);
    git(["push", "-q", "origin", "main"]);

    git(["checkout", "-q", "-b", BRANCH]);
    git(["push", "-q", "-u", "origin", BRANCH]);

    await createWorkingState();
    const scenario = display(await readScenario());

    await mkdir(path.dirname(outFile), { recursive: true });
    await writeFile(outFile, `${JSON.stringify(scenario, null, 2)}\n`, "utf8");

    const size = Buffer.byteLength(JSON.stringify(scenario));
    console.log(`wrote ${path.relative(root, outFile)} (${(size / 1024).toFixed(0)} kB)`);
    console.log(`branch ${scenario.status.branch} · ${scenario.logItems.length} commits · ` +
      `${scenario.status.changes.length} changes · ${scenario.status.untracked.length} untracked`);
  } finally {
    await rm(cloneDir, { recursive: true, force: true });
    if (bareDir) await rm(bareDir, { recursive: true, force: true });
  }
}

await main();
