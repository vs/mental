import { pythonLanguage } from "@codemirror/lang-python";
import { rustLanguage } from "@codemirror/lang-rust";
import {
  HighlightStyle,
  syntaxHighlighting,
  syntaxTree,
} from "@codemirror/language";
import type { EditorState, Extension } from "@codemirror/state";
import {
  getStyleTags,
  styleTags,
  tagHighlighter,
  tags,
} from "@lezer/highlight";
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

/** The words that name nothing. `self` is a keyword, but also a name. */
const wordKinds = tagHighlighter([
  { tag: [tags.comment, tags.literal, tags.keyword], class: "no-name" },
  { tag: tags.self, class: "name" },
]);

const python = pythonLanguage.configure({
  props: [
    styleTags({
      type: tags.definitionKeyword,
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

/** Tells by what gives the text its colors: without any, each word can be one. */
export function canBeName(state: EditorState, position: number): boolean {
  const node = syntaxTree(state).resolveInner(position, 1);
  return wordKinds.style(getStyleTags(node)?.tags ?? []) !== "no-name";
}
