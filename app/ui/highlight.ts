import { pythonLanguage } from "@codemirror/lang-python";
import { rustLanguage } from "@codemirror/lang-rust";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { styleTags, tags } from "@lezer/highlight";

const colors = HighlightStyle.define([
  {
    tag: [tags.keyword, tags.operatorKeyword, tags.modifier, tags.self],
    color: "var(--accent-text)",
  },
  {
    tag: [tags.string, tags.character],
    color: "var(--warning)",
  },
  { tag: [tags.number, tags.bool, tags.null], color: "var(--danger)" },
  { tag: tags.meta, color: "var(--info)" },
  { tag: tags.comment, color: "var(--muted-text)" },
]);

const python = pythonLanguage.configure({
  props: [
    styleTags({
      'Decorator/VariableName Decorator/PropertyName Decorator/"."': tags.meta,
    }),
  ],
});

/** The colors of a Python or Rust file; none for any other. */
export function highlighting(path: string): Extension {
  if (/\.pyi?$/.test(path)) return [python, syntaxHighlighting(colors)];
  if (/\.rs$/.test(path)) return [rustLanguage, syntaxHighlighting(colors)];
  return [];
}
