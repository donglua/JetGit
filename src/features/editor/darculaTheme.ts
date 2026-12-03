import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { tags } from "@lezer/highlight";

const colors = {
  keyword: "#CC7832", string: "#6A8759", number: "#6897BB", comment: "#808080",
  type: "#A9B7C6", function: "#FFC66D", variable: "#A9B7C6", operator: "#A9B7C6",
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
  { tag: tags.heading, color: colors.keyword, fontWeight: "bold" },
  { tag: tags.link, color: "#6897BB", textDecoration: "underline" },
]);

export const darculaTheme = [
  EditorView.theme({
    "&": { backgroundColor: "#1E1F22", color: "#A9B7C6", fontSize: "var(--editor-font-size, 14px)" },
    ".cm-content": { caretColor: "#BCBEC4", padding: "8px 0" },
    ".cm-gutters": { backgroundColor: "#1E1F22", color: "#606366", border: "none", paddingLeft: "4px" },
    ".cm-activeLine": { backgroundColor: "#26282E" },
    ".cm-activeLineGutter": { backgroundColor: "#26282E", color: "#A9B7C6" },
    ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": { backgroundColor: "#214283 !important" },
    ".cm-cursor": { borderLeftColor: "#BCBEC4" },
    ".cm-panels": { backgroundColor: "#2B2D30", color: "#BCBEC4" },
    ".cm-panels.cm-panels-top": { borderBottom: "1px solid #393B40" },
    ".cm-searchMatch": { backgroundColor: "#32503D" },
    ".cm-searchMatch-selected": { backgroundColor: "#214283" },
    ".cm-tooltip": { backgroundColor: "#2B2D30", border: "1px solid #393B40" },
  }, { dark: true }),
  syntaxHighlighting(highlight),
];
