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

/**
 * Where the name of the innermost symbol around a position is, among those of
 * this name, and the name of the symbol it is declared in.
 */
export function findDeclared(
  symbols: DocumentSymbol[],
  name: string,
  position: Position,
  container: string | null = null,
): { position: Position; container: string | null } | null {
  for (const symbol of symbols) {
    if (!holds(symbol.range, position)) continue;
    const { children = [], selectionRange } = symbol;
    const below = findDeclared(children, name, position, symbol.name);
    if (below) return below;
    if (symbol.name === name) {
      return { position: selectionRange.start, container };
    }
  }
  return null;
}

/** The protocol's numbers for a method, a constructor and a function. */
const FUNCTIONS = [6, 9, 12];

/** Whether a position is inside a function, and not in its own name. */
export function isInFunction(
  symbols: DocumentSymbol[],
  position: Position,
): boolean {
  return symbols.some(
    ({ kind, range, selectionRange, children = [] }) =>
      holds(range, position) &&
      !holds(selectionRange, position) &&
      (FUNCTIONS.includes(kind) || isInFunction(children, position)),
  );
}

/** Whether a name starts where the file does, as a module's declaration does. */
export function hasNameAtStart(symbols: DocumentSymbol[]): boolean {
  return symbols.some(
    ({ selectionRange: { start } }) =>
      start.line === 0 && start.character === 0,
  );
}

function holds({ start, end }: Range, position: Position): boolean {
  return !isBefore(position, start) && !isBefore(end, position);
}

function isBefore(one: Position, other: Position): boolean {
  return one.line === other.line
    ? one.character < other.character
    : one.line < other.line;
}

/** As the page counts them. */
export const linesOf = (text: string) => text.split(/\r\n|\r|\n/);

/** Whether a text has the position. */
export function isInText(text: string, { line, character }: Position): boolean {
  const found = linesOf(text)[line];
  return found !== undefined && character <= found.length;
}
