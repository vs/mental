import type { Usage } from "../../host/contract.ts";

const MOST_BEFORE = 24;
const MOST_FROM_NAME = 200;

/** The line of a name without its indent, cut around the name if it's long. */
export function lineAround(
  text: string,
  from: number,
  to: number,
): Pick<Usage, "line" | "name"> {
  const indent = text.length - text.trimStart().length;
  const start = Math.max(Math.min(indent, from), from - MOST_BEFORE);
  const end = Math.min(
    Math.max(text.trimEnd().length, Math.min(to, text.length)),
    from + MOST_FROM_NAME,
  );
  const isCut = start > Math.min(indent, from);
  const before = isCut ? "…" : "";
  const after = end < text.trimEnd().length ? "…" : "";
  const moved = before.length - start;
  return {
    line: `${before}${text.slice(start, end).toWellFormed()}${after}`,
    name: { from: from + moved, to: Math.min(to, end) + moved },
  };
}
