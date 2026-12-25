import { fileURLToPath } from "node:url";
import type { Found, Place } from "../../host/contract.ts";
import { asFailure, Failure } from "../failure.ts";
import { answerWithin } from "../limit.ts";
import type { Document } from "../servers/documents.ts";
import {
  type DocumentSymbol,
  documentSymbols,
  type Location,
  locations,
  type Position,
  type Question,
} from "../servers/messages.ts";
import type { Conversation } from "../servers/server.ts";
import { converseAbout, type Navigation, uriOf } from "./asked.ts";
import { originalsOf } from "./copies.ts";
import { type OpenedFile, openedAt, type Surroundings } from "./places.ts";
import { findByNamePath, namePath } from "./symbols.ts";

interface Limits {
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
export function declarationsAt(
  { answerMs = 7_000, matchMs = 3_000, ...app }: Navigation & Limits,
  place: Place,
): Promise<Found[]> {
  return converseAbout(app, place, async ({ document, position }) => {
    const definition = {
      method: "textDocument/definition",
      params: { textDocument: { uri: uriOf(document) }, position },
      answer: locations,
      limitMs: answerMs,
    };
    const around = await app.store.repositoriesAround(place.repository);
    return async (server, repository) => {
      const surroundings = { repository, around, caches: app.caches };
      const declared = await answerWithin(answerMs, serverIsSlow, () =>
        declaredAt(server, document, definition, surroundings),
      );
      return withOriginals(server, declared, surroundings, matchMs);
    };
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

const serverIsSlow = (limit: string) =>
  `The language server didn't answer within ${limit}. Try again in a moment.`;

const matchIsSlow = (limit: string) =>
  `The linked source wasn't found within ${limit}, so this is the installed copy. Try again in a moment.`;
