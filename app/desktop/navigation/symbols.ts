import type { DocumentSymbol, Position, Range } from "../servers/messages.ts";

/** The names around and of the symbol whose own name is at a position. */
export function namePath(
  symbols: DocumentSymbol[],
  position: Position,
): string[] | null {
  for (const { name, selectionRange, children = [] } of symbols) {
    if (holds(selectionRange, position)) return [name];
    const below = namePath(children, position);
    if (below) return [name, ...below];
  }
  return null;
}

/** Where the name of the first symbol with this path starts. */
export function findByNamePath(
  symbols: DocumentSymbol[],
  [name, ...rest]: string[],
): Position | null {
  for (const symbol of symbols) {
    if (symbol.name !== name) continue;
    if (rest.length === 0) return symbol.selectionRange.start;
    const below = findByNamePath(symbol.children ?? [], rest);
    if (below) return below;
  }
  return null;
}

function holds({ start, end }: Range, position: Position): boolean {
  return !isBefore(position, start) && !isBefore(end, position);
}

function isBefore(one: Position, other: Position): boolean {
  return one.line === other.line
    ? one.character < other.character
    : one.line < other.line;
}

/** Whether a text has the position, with lines as the page counts them. */
export function isInText(text: string, { line, character }: Position): boolean {
  const found = text.split(/\r\n|\r|\n/)[line];
  return found !== undefined && character <= found.length;
}
