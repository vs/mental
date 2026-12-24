import { pythonLanguage } from "@codemirror/lang-python";
import { rustLanguage } from "@codemirror/lang-rust";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { styleTags, tags } from "@lezer/highlight";
import type { Language } from "../host/contract.ts";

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

const parsers: Record<Language, Extension> = { python, rust: rustLanguage };

export function languageOf(path: string): Language | undefined {
  if (/\.pyi?$/.test(path)) return "python";
  if (/\.rs$/.test(path)) return "rust";
  return undefined;
}

/** The colors of a Python or Rust file; none for any other. */
export function highlighting(path: string): Extension {
  const language = languageOf(path);
  return language ? [parsers[language], syntaxHighlighting(colors)] : [];
}
