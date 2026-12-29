import {
  MOST_NAMES,
  type NamedPlace,
  type Place,
} from "../../host/contract.ts";
import { shownName } from "../../host/raw-name.ts";

export type FileName = Pick<Place, "repository" | "path">;
export type NamedSymbol = NamedPlace & { symbol: object };

/**
 * The best of the files whose path as shown has the letters of the query in this
 * order, whatever their case, and how many files have them. Those with all of
 * them in the file's name are first, then the shorter path, then by path.
 */
export function rankFiles<T extends FileName>(
  query: string,
  files: T[],
): { best: T[]; count: number } {
  const letters = [...folded(query).replaceAll(/\s/gu, "")];
  const byName: T[] = [];
  const byFolder: T[] = [];
  for (const file of files) {
    const path = folded(shownName(file.path));
    if (hasLetters(path, letters, path.lastIndexOf("/") + 1)) byName.push(file);
    else if (hasLetters(path, letters, 0)) byFolder.push(file);
  }
  return {
    best: [byName, byFolder].flatMap(firstByPath).slice(0, MOST_NAMES),
    count: byName.length + byFolder.length,
  };
}

/** Sorting all files of a large repository would take most of a search's time. */
function firstByPath<T extends FileName>(files: T[]): T[] {
  let first: T[] = [];
  let last: T | undefined;
  for (const file of files) {
    if (last && comparePaths(file, last) >= 0) continue;
    first.push(file);
    if (first.length < 2 * MOST_NAMES) continue;
    first = first.sort(comparePaths).slice(0, MOST_NAMES);
    last = first.at(-1);
  }
  return first.sort(comparePaths);
}

/** The closest name first: any that was found has all letters of the query. */
export function rankSymbols<T extends NamedSymbol>(symbols: T[]): T[] {
  const nameOf = ({ symbol }: T) => symbol.name;
  return symbols.toSorted(
    (one, other) =>
      nameOf(one).length - nameOf(other).length ||
      compare(nameOf(one), nameOf(other)) ||
      comparePaths(one.place, other.place) ||
      one.place.line - other.place.line ||
      one.place.column - other.place.column,
  );
}

/** Upper case, since `ß` and `SS` or `ς` and `σ` are the same only there. */
const folded = (text: string) => text.normalize("NFC").toUpperCase();

function hasLetters(text: string, letters: string[], from: number): boolean {
  let at = from;
  return letters.every((letter) => {
    const found = text.indexOf(letter, at);
    at = found + letter.length;
    return found !== -1;
  });
}

function comparePaths(one: FileName, other: FileName): number {
  return (
    one.path.length - other.path.length ||
    compare(one.path, other.path) ||
    compare(one.repository, other.repository)
  );
}

function compare(one: string, other: string): number {
  if (one === other) return 0;
  return one < other ? -1 : 1;
}
