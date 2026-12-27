import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { Found, Place } from "../../host/contract.ts";
import { asFailure, Failure } from "../failure.ts";
import { answerWithin, type Limit, startLimit } from "../limit.ts";
import type { Document } from "../servers/documents.ts";
import {
  type Location,
  locations,
  type Position,
  type Question,
} from "../servers/messages.ts";
import type { Conversation } from "../servers/server.ts";
import type { WorkspaceRepository } from "../trust.ts";
import {
  type Asked,
  converseAbout,
  type Navigation,
  symbolsOf,
  uriOf,
} from "./asked.ts";
import { originalsOf } from "./copies.ts";
import {
  type OpenedFile,
  openedAt,
  placeAt,
  type Surroundings,
} from "./places.ts";
import { findByNamePath, namePath } from "./symbols.ts";

interface Limits {
  /** A jump has 10 s in all, once its server is ready. */
  answerMs?: number;
  matchMs?: number;
  /** How long a server may still name a file that it was told is gone. */
  goneMs?: number;
}

/** How often the declaration is asked for again, once more files are open. */
const MOST_ROUNDS = 3;

/** Between two questions while the server still names a file that is gone. */
const ASK_AGAIN_MS = 50;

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
 * added repository is looked for there, by its module and qualified name.
 */
export function declarationsAt(
  {
    answerMs = 7_000,
    matchMs = 3_000,
    goneMs = 3_000,
    ...app
  }: Navigation & Limits,
  place: Place,
  by = place.repository,
): Promise<Found[]> {
  const prepare = async ({ document, position }: Asked) => {
    const definition = {
      method: "textDocument/definition",
      params: { textDocument: { uri: uriOf(document) }, position },
      answer: locations,
      limitMs: answerMs,
    };
    const around = await app.store.repositoriesAround(place.repository);
    return async (server: Conversation, repository: WorkspaceRepository) => {
      const surroundings = { repository, around, caches: app.caches };
      const declared = await answerWithin(answerMs, serverIsSlow, () =>
        declaredAt(server, document, { definition, goneMs }, surroundings),
      );
      return withOriginals(server, declared, surroundings, matchMs);
    };
  };
  return converseAbout(app, place, prepare, by);
}

/**
 * Asks until each file that the server names is open in it: only then does it
 * count the columns in them as the page does, and know what is there now. It is
 * asked again too while it names a file that is gone: rust-analyzer can answer
 * from before it was told.
 */
async function declaredAt(
  server: Conversation,
  asked: Document,
  { definition, goneMs }: { definition: Question<Location[]>; goneMs: number },
  surroundings: Surroundings,
): Promise<Answer> {
  const files = new Map<string, OpenedFile | Failure>();
  const read = (uri: string) => openedAt(uri, asked.language, surroundings);
  server.open(asked);
  let limit: Limit | undefined;
  try {
    for (let round = 1; ; ) {
      const answer = await server.ask(definition);
      const news = await readNews(server, answer, files, read);
      if (news.isStale) {
        limit ??= startLimit(goneMs);
        if (limit.left() > 0) {
          await pause(ASK_AGAIN_MS);
          continue;
        }
      }
      if (!news.isAny || round === MOST_ROUNDS) {
        return openable(
          answer.map(({ uri, range }) => ({
            file: files.get(uri) as OpenedFile | Failure,
            position: range.start,
          })),
        );
      }
      round += 1;
    }
  } finally {
    limit?.stop();
  }
}

/**
 * Opens the files of an answer that aren't open yet, and tells the server once
 * of each that is gone. An answer that names one after that is stale.
 */
async function readNews(
  server: Conversation,
  answer: Location[],
  files: Map<string, OpenedFile | Failure>,
  read: (uri: string) => Promise<OpenedFile | Failure>,
): Promise<{ isAny: boolean; isStale: boolean }> {
  const news = { isAny: false, isStale: false };
  for (const uri of new Set(answer.map(({ uri }) => uri))) {
    const before = files.get(uri);
    if (before && !isMissing(before)) continue;
    const file = await read(uri);
    files.set(uri, file);
    if (before && isMissing(file)) news.isStale = true;
    else {
      news.isAny = true;
      if (!(file instanceof Failure)) server.open(file.document);
      else if (isMissing(file)) server.tellGone(fileURLToPath(uri));
    }
  }
  return news;
}

const isMissing = (file: OpenedFile | Failure) =>
  file instanceof Failure && file.category === "not-found";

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

function direct({ file, position }: Declared): Found {
  return {
    place: placeAt(file, position),
    matchedByName: false,
    installedCopy: null,
    problem: null,
  };
}

const serverIsSlow = (limit: string) =>
  `The language server didn't answer within ${limit}. Try again in a moment.`;

const matchIsSlow = (limit: string) =>
  `The source in the workspace wasn't found within ${limit}, so this is the installed copy. Try again in a moment.`;
