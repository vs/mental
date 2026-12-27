import type { NamedPlace, Place } from "../../host/contract.ts";
import { shownName } from "../../host/raw-name.ts";

export type FileName = Pick<Place, "repository" | "path">;
export type NamedSymbol = NamedPlace & { symbol: object };

/**
 * The files whose path as shown has the letters of the query in this order, whatever
 * their case. Those with all of them in the file's name are first, then the
 * shorter path, then by path.
 */
export function rankFiles<T extends FileName>(query: string, files: T[]): T[] {
  const letters = [...folded(query).replaceAll(/\s/gu, "")];
  const byName: T[] = [];
  const byFolder: T[] = [];
  for (const file of files) {
    const path = folded(shownName(file.path));
    if (hasLetters(path, letters, path.lastIndexOf("/") + 1)) byName.push(file);
    else if (hasLetters(path, letters, 0)) byFolder.push(file);
  }
  return [byName, byFolder].flatMap((each) => each.sort(comparePaths));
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
