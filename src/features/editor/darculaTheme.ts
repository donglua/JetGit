import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { useEffect, useState } from "react";
import { useSettingsStore, type ThemeMode } from "../../stores/settingsStore";

const colors = {
  keyword: "var(--syntax-keyword)", string: "var(--syntax-string)", number: "var(--syntax-number)", comment: "var(--syntax-comment)",
  type: "var(--syntax-type)", function: "var(--syntax-function)", variable: "var(--syntax-variable)", operator: "var(--syntax-operator)",
};
const highlight = HighlightStyle.define([
  { tag: [tags.keyword, tags.modifier, tags.controlKeyword, tags.self], color: colors.keyword },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: colors.string },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: colors.number },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: colors.comment, fontStyle: "italic" },
  { tag: [tags.typeName, tags.className, tags.tagName], color: colors.type },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: colors.function },
  { tag: [tags.meta, tags.processingInstruction], color: colors.function },
  { tag: [tags.variableName, tags.propertyName, tags.attributeName], color: colors.variable },
  { tag: [tags.operator, tags.punctuation], color: colors.operator },
  { tag: tags.heading, color: colors.keyword, fontWeight: "500" },
  { tag: tags.link, color: "var(--accent-text)", textDecoration: "underline" },
]);

export function resolveEditorThemeMode(theme: ThemeMode): "light" | "dark" {
  if (theme === "light" || theme === "dark") return theme;
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  }
  return "dark";
}

export function useResolvedTheme(): "light" | "dark" {
  const theme = useSettingsStore((state) => state.theme);
  const [resolved, setResolved] = useState<"light" | "dark">(() => resolveEditorThemeMode(theme));

  useEffect(() => {
    setResolved(resolveEditorThemeMode(theme));
    if (theme !== "system" || typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(prefers-color-scheme: light)");
    const onChange = () => setResolved(media.matches ? "light" : "dark");
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [theme]);

  return resolved;
}

function buildEditorTheme(dark: boolean): Extension {
  return [
    EditorView.theme({
      "&": { backgroundColor: "var(--surface-editor)", color: "var(--syntax-variable)", fontSize: "var(--editor-font-size)" },
      ".cm-content": { caretColor: "var(--text-primary)", padding: "12px 0" },
      ".cm-gutters": { backgroundColor: "var(--surface-editor)", color: "var(--text-muted)", border: "none", paddingLeft: "6px" },
      ".cm-lineNumbers .cm-gutterElement": { minWidth: "36px", padding: "0 8px 0 4px" },
      ".cm-activeLine": { backgroundColor: "var(--editor-active-line)" },
      ".cm-activeLineGutter": { backgroundColor: "var(--editor-active-line)", color: "var(--text-primary)" },
      ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": { backgroundColor: "var(--editor-selection) !important" },
      ".cm-cursor": { borderLeftColor: "var(--text-primary)" },
      ".cm-panels": { backgroundColor: "var(--surface-chrome)", color: "var(--text-primary)" },
      ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--border-subtle)" },
      ".cm-panels.cm-panels-bottom": { borderTop: "1px solid var(--border-subtle)" },
      ".cm-panels .cm-textfield": { backgroundColor: "var(--surface-input)", color: "var(--text-primary)", border: "1px solid var(--border-strong)", borderRadius: "5px", outline: "none" },
      ".cm-panels .cm-button": { backgroundColor: "var(--surface-hover)", color: "var(--text-primary)", backgroundImage: "none", border: "1px solid var(--border-subtle)", borderRadius: "5px" },
      ".cm-searchMatch": { backgroundColor: "var(--surface-selected)", outline: "1px solid var(--border-strong)" },
      ".cm-searchMatch-selected": { backgroundColor: "var(--editor-selection)", outline: "1px solid var(--accent-text)" },
      ".cm-tooltip": { backgroundColor: "var(--surface-overlay)", color: "var(--text-primary)", border: "1px solid var(--border-strong)", borderRadius: "6px", boxShadow: "var(--elevation-overlay)" },
      // Override @codemirror/merge baseTheme (&light/&dark) with higher specificity (&&)
      "&&.cm-merge-a .cm-changedLine, && .cm-deletedChunk": { backgroundColor: "var(--diff-deleted-line)" },
      "&&.cm-merge-b .cm-changedLine": { backgroundColor: "var(--diff-added-line)" },
      "&& .cm-inlineChangedLine": { backgroundColor: "var(--diff-modified-line)" },
      "&&.cm-merge-a .cm-changedText, && .cm-deletedChunk .cm-deletedText, &&.cm-merge-b .cm-deletedText": {
        background: "var(--diff-deleted-text)",
        borderRadius: "2px",
      },
      "&&.cm-merge-b .cm-changedText": {
        background: "var(--diff-added-text)",
        borderRadius: "2px",
      },
      "&&.cm-merge-a .cm-changedLineGutter, && .cm-deletedLineGutter": {
        backgroundColor: "var(--diff-deleted-gutter)",
      },
      "&&.cm-merge-b .cm-changedLineGutter": {
        backgroundColor: "var(--diff-added-gutter)",
      },
      "&& .cm-inlineChangedLineGutter": {
        backgroundColor: "var(--diff-inline-modified-gutter)",
      },
      "&& .cm-mergeSpacer": {
        backgroundColor: "var(--diff-spacer-bg)",
      },
      "&& .cm-collapsedLines": {
        color: "var(--diff-collapsed-fg)",
        background: "var(--diff-collapsed-bg)",
        borderTop: "1px solid var(--border-subtle)",
        borderBottom: "1px solid var(--border-subtle)",
        padding: "4px 10px",
        fontFamily: "var(--font-ui)",
        fontSize: "12px",
      },
      "&& .cm-collapsedLines:hover": {
        color: "var(--text-primary)",
        background: "var(--surface-hover)",
      },
    }, { dark }),
    syntaxHighlighting(highlight),
  ];
}

const DARK_THEME: Extension = buildEditorTheme(true);
const LIGHT_THEME: Extension = buildEditorTheme(false);

/** Returns the cached CodeMirror theme extension singleton for the active light/dark mode. */
export function createEditorTheme(dark: boolean): Extension {
  return dark ? DARK_THEME : LIGHT_THEME;
}

export const darculaTheme = createEditorTheme(true);
