import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Found, Language, Place } from "../../host/contract.ts";
import { asFailure, Failure } from "../failure.ts";
import { answerWithin, diskIsSlow } from "../limit.ts";
import type { DocumentSymbol, Position } from "../servers/messages.ts";
import type { LinkedRepository } from "../trust.ts";
import { DISK_MS, type Navigation, requireInText, symbolsOf } from "./asked.ts";
import {
  languageOf,
  type OpenedFile,
  openedAt,
  type Surroundings,
} from "./places.ts";
import { hasNameAtStart, isInFunction, linesOf, namePath } from "./symbols.ts";

type Searching = Navigation & { signal: AbortSignal };

/** A name's declaration, with its file as it was when the search began. */
export interface Declared {
  file: OpenedFile;
  position: Position;
  name: string;
  /** The names around it and its own, or why nobody says them. */
  path: string[] | Failure;
  /** Whether it is declared in a function, and so for its repository alone. */
  isLocal: boolean;
}

/** How long a server that just answered has to list the names in a file. */
const SYMBOLS_MS = 7_000;

/**
 * Each declaration, as the server that found it knows it: that one runs, and
 * what a file declares is the same to every server.
 */
export async function declaredBy(
  found: Found[],
  app: Searching,
  place: Place,
): Promise<{ around: LinkedRepository[]; declared: Declared[] }> {
  const { diskMs = DISK_MS, store, servers, caches, signal } = app;
  const language = languageOf(place.path);
  const { around, name, files } = await answerWithin(
    diskMs,
    diskIsSlow,
    async () => {
      const around = await store.repositoriesAround(place.repository);
      signal.throwIfAborted();
      const open = async (each: Place) =>
        fileAt(each, language, {
          repository: repositoryIn(around, each.repository),
          around,
          caches,
        });
      const name = wordAt(await open(place), positionOf(place));
      const files: OpenedFile[] = [];
      for (const { place } of found) files.push(await open(place));
      return { around, name, files };
    },
  );
  const { listed } = await store.withRepository(
    place.repository,
    (repository) => ({
      listed: servers
        .converse(
          repository,
          language,
          (server) =>
            Promise.all(
              files.map((file) => symbolsOf(server, file, SYMBOLS_MS)),
            ),
          signal,
        )
        .catch(asFailure),
    }),
  );
  const symbols = await listed;
  signal.throwIfAborted();
  return {
    around,
    declared: found.map(({ place }, index) =>
      declaredAt(
        { place, file: files[index] as OpenedFile },
        name,
        symbols instanceof Failure
          ? symbols
          : (symbols[index] as DocumentSymbol[]),
      ),
    ),
  };
}

function declaredAt(
  { place, file }: { place: Place; file: OpenedFile },
  askedName: string,
  symbols: DocumentSymbol[] | Failure,
): Declared {
  const { position, isAttribute } = nameIn(file, positionOf(place), askedName);
  const isStart = position.line === 0 && position.character === 0;
  const declared = { file, position, name: wordAt(file, position) };
  if (symbols instanceof Failure) {
    if (isStart) throw symbols;
    return { ...declared, path: symbols, isLocal: false };
  }
  if (isStart && !hasNameAtStart(symbols)) throw isModule(file);
  return {
    ...declared,
    path: namePath(symbols, position) ?? isUnnamed(declared),
    isLocal: !isAttribute && isInFunction(symbols, position),
  };
}

/** ty says of an attribute where all of `self.size` is, which a method sets. */
function nameIn(
  file: OpenedFile,
  position: Position,
  name: string,
): { position: Position; isAttribute: boolean } {
  requireInText(file.document, position);
  const line = linesOf(file.document.text)[position.line] as string;
  const whole = `${/^[\p{L}\p{N}_.]*/u.exec(line.slice(position.character))}`;
  const isAttribute = whole.endsWith(`.${name}`);
  const character = isAttribute
    ? position.character + whole.length - name.length
    : position.character;
  return { position: { ...position, character }, isAttribute };
}

const isUnnamed = ({ name, file }: Pick<Declared, "name" | "file">) =>
  new Failure({
    category: "unavailable",
    message: `The language server doesn't say what ${name} in ${file.document.path} belongs to, so it can't be found in another copy of that file. Search from a class or a function around it.`,
  });

const isModule = ({ path }: OpenedFile) =>
  new Failure({
    category: "validation",
    message: `This is a module, ${path}, and the app finds the usages of what is in one. Search from a class, a function or another name in it.`,
  });

export function repositoryIn(
  around: LinkedRepository[],
  id: string,
): LinkedRepository {
  const found = around.find((each) => each.id === id);
  if (found) return found;
  throw new Failure({
    category: "not-found",
    message:
      "The repository was unlinked while its declaration was found. Search again from another one.",
  });
}

const positionOf = ({ line, column }: Place): Position => ({
  line,
  character: column,
});

export async function fileAt(
  { repository, path }: Pick<Place, "repository" | "path">,
  language: Language,
  surroundings: Surroundings,
): Promise<OpenedFile> {
  const { path: folder } = repositoryIn(surroundings.around, repository);
  const { href } = pathToFileURL(resolve(folder, path));
  const file = await openedAt(href, language, surroundings);
  if (file instanceof Failure) throw file;
  return file;
}

/** The whole name that a position is in, or at the end of. */
function wordAt({ document }: OpenedFile, position: Position): string {
  requireInText(document, position);
  const line = linesOf(document.text)[position.line] as string;
  const before = /[\p{L}\p{N}_]*$/u.exec(line.slice(0, position.character));
  const after = /^[\p{L}\p{N}_]*/u.exec(line.slice(position.character));
  return `${before}${after}`;
}
