import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { tags } from "@lezer/highlight";

const colors = {
  keyword: "var(--syntax-keyword)", string: "var(--syntax-string)", number: "var(--syntax-number)", comment: "var(--syntax-comment)",
  type: "var(--syntax-type)", function: "var(--syntax-function)", variable: "var(--syntax-variable)", operator: "var(--syntax-variable)",
};
const highlight = HighlightStyle.define([
  { tag: [tags.keyword, tags.modifier, tags.controlKeyword], color: colors.keyword },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: colors.string },
  { tag: [tags.number, tags.bool, tags.null], color: colors.number },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: colors.comment, fontStyle: "italic" },
  { tag: [tags.typeName, tags.className, tags.tagName], color: colors.type },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: colors.function },
  { tag: [tags.variableName, tags.propertyName, tags.attributeName], color: colors.variable },
  { tag: [tags.operator, tags.punctuation], color: colors.operator },
  { tag: tags.heading, color: colors.keyword, fontWeight: "500" },
  { tag: tags.link, color: "var(--accent-text)", textDecoration: "underline" },
]);

export const darculaTheme = [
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
  }, { dark: true }),
  syntaxHighlighting(highlight),
];
