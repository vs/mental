import { pythonLanguage } from "@codemirror/lang-python";
import { rustLanguage } from "@codemirror/lang-rust";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { tags } from "@lezer/highlight";

const colors = HighlightStyle.define([
  {
    tag: [tags.keyword, tags.operatorKeyword, tags.modifier, tags.self],
    color: "var(--accent-text)",
  },
  {
    tag: [tags.string, tags.character, tags.number, tags.bool, tags.null],
    color: "var(--info)",
  },
  { tag: [tags.comment, tags.meta], color: "var(--muted-text)" },
]);

/** The colors of a Python or Rust file; none for any other. */
export function highlighting(path: string): Extension {
  if (/\.pyi?$/.test(path)) return [pythonLanguage, syntaxHighlighting(colors)];
  if (/\.rs$/.test(path)) return [rustLanguage, syntaxHighlighting(colors)];
  return [];
}
