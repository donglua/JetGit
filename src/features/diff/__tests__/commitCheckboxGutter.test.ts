import { GutterMarker } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import type { FileDiff } from "../../../types/ipc";
import type { BlameRowMeta } from "../../../utils/blameFormat";
import { BlameMarker } from "../../editor/blameGutter";
import {
  CommitMarker,
  buildCommitGutterIndex,
  refreshCommitGutterEffect,
  resolveMarkerVisualState,
} from "../commitCheckboxGutter";

const diff: FileDiff = {
  path: "a.ts",
  oldPath: null,
  kind: "text",
  isReadOnly: false,
  baseContent: "1\n2\n",
  modifiedContent: "1\n2b\n3\n",
  baseImageUrl: null,
  modifiedImageUrl: null,
  baseSize: 4,
  modifiedSize: 7,
  modifiedMtimeMs: null,
  hunks: [
    {
      id: 0,
      oldStart: 2,
      oldCount: 1,
      newStart: 2,
      newCount: 2,
      lines: [
        { lineIndex: 0, tag: "delete", oldLine: 2, newLine: null, text: "2" },
        { lineIndex: 1, tag: "insert", oldLine: null, newLine: 2, text: "2b" },
        { lineIndex: 2, tag: "insert", oldLine: null, newLine: 3, text: "3" },
      ],
    },
  ],
};

describe("commitCheckboxGutter index", () => {
  it("precomputes hunk line indices in O(1) lookup map", () => {
    const index = buildCommitGutterIndex(diff);
    expect(index.get(2)).toEqual({
      lineIndex: 1,
      hunkId: 0,
      hunkStart: true,
      hunkChangedIndices: [0, 1, 2],
    });
    expect(index.get(3)).toEqual({
      lineIndex: 2,
      hunkId: 0,
      hunkStart: false,
      hunkChangedIndices: [0, 1, 2],
    });
  });

  it("handles context equal lines before changed lines in a hunk", () => {
    const withContext: FileDiff = {
      ...diff,
      hunks: [
        {
          id: 0,
          oldStart: 1,
          oldCount: 2,
          newStart: 1,
          newCount: 3,
          lines: [
            { lineIndex: 0, tag: "equal", oldLine: 1, newLine: 1, text: "1" },
            { lineIndex: 1, tag: "delete", oldLine: 2, newLine: null, text: "2" },
            { lineIndex: 2, tag: "insert", oldLine: null, newLine: 2, text: "2b" },
            { lineIndex: 3, tag: "insert", oldLine: null, newLine: 3, text: "3" },
          ],
        },
      ],
    };
    const index = buildCommitGutterIndex(withContext);
    expect(index.get(1)).toBeUndefined();
    expect(index.get(2)?.hunkStart).toBe(true);
    expect(index.get(2)?.hunkChangedIndices).toEqual([1, 2, 3]);
    expect(index.get(3)?.hunkStart).toBe(false);
  });

  it("computes checked/indeterminate state from Set without rescanning hunks", () => {
    const index = buildCommitGutterIndex(diff);
    expect(
      resolveMarkerVisualState(index.get(2)!, { kind: "partial", selectedLineIndices: [1] }),
    ).toEqual({ checked: false, indeterminate: true });
    expect(
      resolveMarkerVisualState(index.get(2)!, { kind: "partial", selectedLineIndices: [0, 1, 2] }),
    ).toEqual({ checked: true, indeterminate: false });
    expect(resolveMarkerVisualState(index.get(2)!, { kind: "full" })).toEqual({
      checked: true,
      indeterminate: false,
    });
    expect(resolveMarkerVisualState(index.get(2)!, { kind: "none" })).toEqual({
      checked: false,
      indeterminate: false,
    });
    expect(
      resolveMarkerVisualState(index.get(3)!, { kind: "partial", selectedLineIndices: [2] }),
    ).toEqual({ checked: true, indeterminate: false });
    expect(
      resolveMarkerVisualState(index.get(3)!, { kind: "partial", selectedLineIndices: [1] }),
    ).toEqual({ checked: false, indeterminate: false });
  });

  it("exports refreshCommitGutterEffect", () => {
    const effect = refreshCommitGutterEffect.of();
    expect(effect.is(refreshCommitGutterEffect)).toBe(true);
  });
});

describe("CommitMarker.eq", () => {
  const base = {
    lineIndex: 1,
    hunkId: 0,
    hunkStart: true,
    checked: true,
    indeterminate: false,
  };

  it("returns true when all 5 visual fields match", () => {
    const a = new CommitMarker(base);
    const b = new CommitMarker({ ...base });
    expect(a.eq(b)).toBe(true);
  });

  it("returns false when any of the 5 visual fields differ or other is a different marker", () => {
    const a = new CommitMarker(base);
    expect(a.eq(new CommitMarker({ ...base, lineIndex: 2 }))).toBe(false);
    expect(a.eq(new CommitMarker({ ...base, hunkId: 1 }))).toBe(false);
    expect(a.eq(new CommitMarker({ ...base, hunkStart: false }))).toBe(false);
    expect(a.eq(new CommitMarker({ ...base, checked: false }))).toBe(false);
    expect(a.eq(new CommitMarker({ ...base, indeterminate: true }))).toBe(false);
    expect(a.eq(new (class extends GutterMarker {})())).toBe(false);
  });
});

describe("BlameMarker.eq", () => {
  const baseMeta: BlameRowMeta = {
    line: {
      lineNumber: 1,
      hash: "abc1234",
      shortHash: "abc1234",
      author: "Alice",
      authorMail: "alice@example.com",
      authorTime: 1700000000,
      summary: "Initial commit",
      isUncommitted: false,
    },
    isGroupStart: true,
    ageBucket: 3,
    label: "2023-11-14  Alice",
    tooltip: "abc1234 · Alice",
  };

  it("returns true when hash, isUncommitted, ageBucket, isGroupStart, label, and tooltip match", () => {
    const a = new BlameMarker(baseMeta, () => {});
    const b = new BlameMarker({ ...baseMeta, line: { ...baseMeta.line, lineNumber: 2 } }, () => {});
    expect(a.eq(b)).toBe(true);
  });

  it("returns false when any compared field differs", () => {
    const a = new BlameMarker(baseMeta, () => {});
    expect(
      a.eq(new BlameMarker({ ...baseMeta, line: { ...baseMeta.line, hash: "def5678" } }, () => {})),
    ).toBe(false);
    expect(
      a.eq(new BlameMarker({ ...baseMeta, line: { ...baseMeta.line, isUncommitted: true } }, () => {})),
    ).toBe(false);
    expect(a.eq(new BlameMarker({ ...baseMeta, ageBucket: 4 }, () => {}))).toBe(false);
    expect(a.eq(new BlameMarker({ ...baseMeta, isGroupStart: false }, () => {}))).toBe(false);
    expect(a.eq(new BlameMarker({ ...baseMeta, label: "other" }, () => {}))).toBe(false);
    expect(a.eq(new BlameMarker({ ...baseMeta, tooltip: "other" }, () => {}))).toBe(false);
  });
});
