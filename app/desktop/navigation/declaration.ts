import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Found, Place } from "../../host/contract.ts";
import { asFailure, Failure } from "../failure.ts";
import { answerWithin, diskIsSlow } from "../limit.ts";
import { readableFile } from "../readable.ts";
import type { Document } from "../servers/documents.ts";
import {
  type DocumentSymbol,
  documentSymbols,
  type Location,
  locations,
  type Position,
  type Question,
} from "../servers/messages.ts";
import type { ServerPool } from "../servers/pool.ts";
import type { Conversation } from "../servers/server.ts";
import type { WorkspaceStore } from "../workspaces.ts";
import { originalsOf } from "./copies.ts";
import {
  documentAt,
  languageOf,
  type OpenedFile,
  openedAt,
  type Surroundings,
} from "./places.ts";
import { findByNamePath, isInText, namePath } from "./symbols.ts";

interface App {
  store: WorkspaceStore;
  servers: ServerPool;
  /** The folder that ty writes its stubs in. */
  caches: string;
  /** How long the disk has before a server is asked. */
  diskMs?: number;
  /** A jump has 10 s in all, once its server is ready. */
  answerMs?: number;
  matchMs?: number;
}

/** How often the declaration is asked for again, once more files are open. */
const MOST_ROUNDS = 3;

/** A declaration's file and the start of its name there. */
interface Declared {
  file: OpenedFile;
  position: Position;
}

interface Answer {
  declared: Declared[];
  /** Why the page can't open another declaration. */
  refusal: Failure | undefined;
}

/**
 * Where the name at a place is declared. A declaration in an installed copy of a
 * linked repository is looked for there, by its module and qualified name.
 */
export async function declarationsAt(
  { store, servers, caches, ...limits }: App,
  place: Place,
): Promise<Found[]> {
  const { diskMs = 35_000, answerMs = 7_000, matchMs = 3_000 } = limits;
  const position = { line: place.line, character: place.column };
  const { answer } = await answerWithin(diskMs, diskIsSlow, async (signal) => {
    const found = await store.withRepository(place.repository, (each) => each);
    const path = resolve(found.path, place.path);
    const file = await readableFile(found, place.path, caches);
    const language = languageOf(place.path);
    const document = await documentAt(path, file, language);
    requireInText(document, position);
    const definition = {
      method: "textDocument/definition",
      params: { textDocument: { uri: uriOf(document) }, position },
      answer: locations,
      limitMs: answerMs,
    };
    const around = await store.repositoriesAround(place.repository);
    return store.withRepository(place.repository, (repository) => {
      signal.throwIfAborted();
      const surroundings = { repository, around, caches };
      return {
        answer: servers.converse(repository, language, async (server) => {
          const declared = await answerWithin(answerMs, serverIsSlow, () =>
            declaredAt(server, document, definition, surroundings),
          );
          return withOriginals(server, declared, surroundings, matchMs);
        }),
      };
    });
  });
  return answer;
}

function requireInText({ path, text }: Document, position: Position): void {
  if (isInText(text, position)) return;
  throw new Failure({
    category: "validation",
    message: `${path} has no line ${position.line + 1} with a column ${position.character + 1}. It may have changed: open it again.`,
  });
}

/**
 * Asks until each file that the server names is open in it: only then does it
 * count the columns in them as the page does, and know what is there now.
 */
async function declaredAt(
  server: Conversation,
  asked: Document,
  definition: Question<Location[]>,
  surroundings: Surroundings,
): Promise<Answer> {
  const files = new Map<string, OpenedFile | Failure>();
  server.open(asked);
  for (let round = 1; ; round += 1) {
    const answer = await server.ask(definition);
    const seen = files.size;
    const answers = [];
    for (const { uri, range } of answer) {
      const file =
        files.get(uri) ?? (await opened(server, uri, asked, surroundings));
      files.set(uri, file);
      answers.push({ file, position: range.start });
    }
    if (files.size === seen || round === MOST_ROUNDS) return openable(answers);
  }
}

/** A declaration's file, open in the server too, or why it can't be. */
async function opened(
  server: Conversation,
  uri: string,
  { language }: Document,
  surroundings: Surroundings,
): Promise<OpenedFile | Failure> {
  const file = await openedAt(uri, language, surroundings);
  if (!(file instanceof Failure)) server.open(file.document);
  else if (file.category === "not-found") server.tellGone(fileURLToPath(uri));
  return file;
}

/** The declarations the page can open. Throws why not, if there are only others. */
function openable(
  answers: { file: OpenedFile | Failure; position: Position }[],
): Answer {
  const declared = answers.flatMap(({ file, position }) =>
    file instanceof Failure ? [] : [{ file, position }],
  );
  const refusal = answers
    .map(({ file }) => file)
    .find((file) => file instanceof Failure);
  if (declared.length === 0 && refusal) throw refusal;
  return { declared, refusal };
}

/** One that can't be matched in time still opens, as the installed copy. */
async function withOriginals(
  server: Conversation,
  { declared, refusal }: Answer,
  surroundings: Surroundings,
  matchMs: number,
): Promise<Found[]> {
  const found = await Promise.all(
    declared.map((each) =>
      answerWithin(matchMs, matchIsSlow, () =>
        originals(server, each, surroundings, matchMs),
      ).catch((error: unknown) => [
        { ...direct(each), problem: asFailure(error).message },
      ]),
    ),
  );
  const places = new Map(
    found.flat().map((each) => [JSON.stringify(each.place), each]),
  );
  const [first, ...others] = places.values();
  if (!first || !refusal) return [...places.values()];
  const another = `Another declaration can't be opened: ${refusal.message}`;
  const problem = first.problem ? `${first.problem} ${another}` : another;
  return [{ ...first, problem }, ...others];
}

async function originals(
  server: Conversation,
  copy: Declared,
  surroundings: Surroundings,
  limitMs: number,
): Promise<Found[]> {
  const { found, problems } = await originalsOf(copy.file, surroundings);
  const places: Found[] = [];
  if (found.length > 0) {
    const path = namePath(
      await symbolsOf(server, copy.file, limitMs),
      copy.position,
    );
    for (const file of found) {
      const position = path
        ? findByNamePath(await symbolsOf(server, file, limitMs), path)
        : startOf(copy.position);
      if (!position) continue;
      places.push({
        place: placeAt(file, position),
        matchedByName: true,
        installedCopy: placeAt(copy.file, copy.position),
        problem: null,
      });
    }
  }
  if (places.length > 0) return places;
  return [{ ...direct(copy), problem: problems[0]?.message ?? null }];
}

/** A module's own declaration is the start of its file. */
function startOf(position: Position): Position | null {
  return position.line === 0 && position.character === 0 ? position : null;
}

function symbolsOf(
  server: Conversation,
  { document }: OpenedFile,
  limitMs: number,
): Promise<DocumentSymbol[]> {
  server.open(document);
  return server.ask({
    method: "textDocument/documentSymbol",
    params: { textDocument: { uri: uriOf(document) } },
    answer: documentSymbols,
    limitMs,
  });
}

function direct({ file, position }: Declared): Found {
  return {
    place: placeAt(file, position),
    matchedByName: false,
    installedCopy: null,
    problem: null,
  };
}

function placeAt(
  { repository, path }: OpenedFile,
  { line, character }: Position,
): Place {
  return { repository, path, line, column: character };
}

const uriOf = ({ path }: Document) => pathToFileURL(path).href;

const serverIsSlow = (limit: string) =>
  `The language server didn't answer within ${limit}. Try again in a moment.`;

const matchIsSlow = (limit: string) =>
  `The linked source wasn't found within ${limit}, so this is the installed copy. Try again in a moment.`;
