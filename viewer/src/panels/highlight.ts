import type { Parser } from "@lezer/common";
import { classHighlighter, highlightTree } from "@lezer/highlight";
import { parser as java } from "@lezer/java";
import { parser as python } from "@lezer/python";

/** A stretch of a file's text and the classes it is drawn with: `tok-keyword`, `tok-string`. */
export type Token = { from: number; to: number; tag: string };

const parsers: Record<string, Parser> = { py: python, java };

/** The highlighted stretches of a Python or Java file; none for any other file. */
export function tokens(path: string, text: string): Token[] {
  const parser = parsers[path.slice(path.lastIndexOf(".") + 1)];
  if (parser === undefined) return [];
  const found: Token[] = [];
  highlightTree(parser.parse(text), classHighlighter, (from, to, tag) => {
    found.push({ from, to, tag });
  });
  return found;
}
