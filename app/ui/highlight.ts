import { pythonLanguage } from "@codemirror/lang-python";
import { rustLanguage } from "@codemirror/lang-rust";
import {
  HighlightStyle,
  type LRLanguage,
  syntaxHighlighting,
  syntaxTree,
} from "@codemirror/language";
import type { EditorState, Extension } from "@codemirror/state";
import {
  getStyleTags,
  highlightCode,
  styleTags,
  tagHighlighter,
  tags,
} from "@lezer/highlight";
import type { Language } from "../host/contract.ts";

const colors = HighlightStyle.define([
  {
    tag: [tags.keyword, tags.operatorKeyword, tags.modifier, tags.self],
    class: "syntax-keyword",
  },
  { tag: [tags.string, tags.character], class: "syntax-string" },
  { tag: [tags.number, tags.bool, tags.null], class: "syntax-value" },
  { tag: tags.meta, class: "syntax-meta" },
  { tag: tags.comment, class: "syntax-comment" },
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

const parsers: Record<Language, LRLanguage> = { python, rust: rustLanguage };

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

export interface ColoredText {
  text: string;
  /** The class that gives it its color, if any does. */
  color: string;
}

/** A text of a language in parts, with the colors of the source. */
export function coloredTexts(text: string, language: Language): ColoredText[] {
  const parts: ColoredText[] = [];
  highlightCode(
    text,
    parsers[language].parser.parse(text),
    colors,
    (text, color) => parts.push({ text, color }),
    () => parts.push({ text: "\n", color: "" }),
  );
  return parts;
}

/** Tells by what gives the text its colors: without any, each word can be one. */
export function canBeName(state: EditorState, position: number): boolean {
  const node = syntaxTree(state).resolveInner(position, 1);
  return wordKinds.style(getStyleTags(node)?.tags ?? []) !== "no-name";
}
