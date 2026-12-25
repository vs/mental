import { relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  type Language,
  MOST_USAGES_AT_ONCE,
  type Place,
  type Result,
  type Usage,
} from "../../host/contract.ts";
import { asFailure, Failure } from "../failure.ts";
import { IN_LIBRARIES } from "../libraries/python.ts";
import { standing } from "../libraries/reading.ts";
import { answerWithin, diskIsSlow } from "../limit.ts";
import { closestRepository } from "../links.ts";
import { Gone } from "../servers/failures.ts";
import {
  type Location,
  locations,
  type Position,
} from "../servers/messages.ts";
import type { Conversation } from "../servers/server.ts";
import type { LinkedRepository } from "../trust.ts";
import {
  DISK_MS,
  type Navigation,
  requireInText,
  symbolsOf,
  uriOf,
} from "./asked.ts";
import { declarationsAt } from "./declaration.ts";
import { lineAround } from "./line.ts";
import {
  documentAt,
  filePathOf,
  languageOf,
  type OpenedFile,
  openedAt,
  type Surroundings,
} from "./places.ts";
import { planUsages, type UsageQuestion } from "./plan-usages.ts";
import { findByNamePath, namePath } from "./symbols.ts";
import { factsAbout } from "./usage-facts.ts";

/** A name's declaration, with its file as it was when the search began. */
interface Declared {
  file: OpenedFile;
  position: Position;
  name: string;
}

/** What to ask of whom, for one search. */
export interface UsagePlan {
  language: Language;
  around: LinkedRepository[];
  /** Where F12 goes to: these aren't usages. */
  declarations: Place[];
  /** By repository, in the order to ask them. */
  questions: Map<string, (UsageQuestion & { declared: Declared })[]>;
  problems: Result<"usages.find">["problems"];
}

/** Finds the declaration first. Throws without one whose usages can be found. */
export async function planSearch(
  app: Navigation & { signal: AbortSignal },
  place: Place,
): Promise<UsagePlan> {
  const found = await declarationsAt(app, place);
  if (found.length === 0) {
    throw new Failure({
      category: "not-found",
      message:
        "Nothing says where this is declared, so its usages can't be found. Choose a name that is declared in your code or in a library.",
    });
  }
  const { diskMs = DISK_MS, store, caches, signal } = app;
  return answerWithin(diskMs, diskIsSlow, async () => {
    const around = await store.repositoriesAround(place.repository);
    signal.throwIfAborted();
    const language = languageOf(place.path);
    const at = (repository: string): Surroundings => ({
      repository: repositoryIn(around, repository),
      around,
      caches,
    });
    const asked = await fileAt(place, language, at(place.repository));
    const askedName = wordAt(asked, positionOf(place));
    const plan: UsagePlan = {
      language,
      around,
      declarations: found.map((each) => each.place),
      questions: new Map(),
      problems: found.flatMap(({ place, problem }) =>
        problem === null
          ? []
          : [{ repository: place.repository, message: problem, command: null }],
      ),
    };
    for (const { place } of found) {
      const surroundings = at(place.repository);
      const file = await fileAt(place, language, surroundings);
      const position = positionOf(place);
      const name = wordAt(file, position);
      const isStart = place.line === 0 && place.column === 0;
      if (isStart && name !== askedName) throw isModule(file);
      const { facts, problems } = await factsAbout(file, surroundings);
      plan.problems.push(...problems);
      for (const question of planUsages(place, facts)) {
        const { repository } = question;
        const others = plan.questions.get(repository) ?? [];
        const declared = { file, position, name };
        plan.questions.set(repository, [...others, { ...question, declared }]);
      }
    }
    return { ...plan, problems: eachOnce(plan.problems) };
  });
}

/** Several declarations can say the same. */
function eachOnce(problems: UsagePlan["problems"]): UsagePlan["problems"] {
  return [
    ...new Map(problems.map((each) => [JSON.stringify(each), each])).values(),
  ];
}

const isModule = ({ path }: OpenedFile) =>
  new Failure({
    category: "validation",
    message: `This is a module, ${path}, and the app finds the usages of what is in one. Search from a class, a function or another name in it.`,
  });

/** What one search has found so far, in all repositories. */
export class Collected {
  /** By place, whether it was found directly. */
  readonly #places = new Map<string, boolean>();
  readonly #tell: (usages: Usage[]) => void;
  #room: number;

  constructor(most: number, tell: (usages: Usage[]) => void) {
    this.#room = most;
    this.#tell = tell;
  }

  /** Whether these many take all the room that is left. */
  isFullWith(more: number): boolean {
    return this.#room <= more;
  }

  /** Whether it says more than what was found at the place before. */
  isNew(place: Place, isByName: boolean): boolean {
    const isDirect = this.#places.get(keyOf(place));
    return isDirect === undefined || !(isDirect || isByName);
  }

  /** Gives how many of them the search has no room for. */
  add(usages: Usage[]): number {
    const told: Usage[] = [];
    let omitted = 0;
    for (const usage of usages) {
      const { place, matchedByName } = usage;
      if (!this.isNew(place, matchedByName)) continue;
      const isKnown = this.#places.has(keyOf(place));
      if (!isKnown && this.#room === 0) omitted += this.omit([place]);
      else {
        this.#places.set(keyOf(place), !matchedByName);
        if (!isKnown) this.#room -= 1;
        told.push(usage);
      }
    }
    for (let start = 0; start < told.length; start += MOST_USAGES_AT_ONCE) {
      this.#tell(told.slice(start, start + MOST_USAGES_AT_ONCE));
    }
    return omitted;
  }

  /** Counts each place once, and never tells of it. */
  omit(places: Place[]): number {
    const before = this.#places.size;
    for (const place of places) this.#places.set(keyOf(place), true);
    return this.#places.size - before;
  }
}

const keyOf = ({ repository, path, line, column }: Place) =>
  `${repository} ${line}:${column} ${path}`;

/** One repository's part of a search, until its server has told all it knows. */
export class RepositorySearch {
  readonly #plan: UsagePlan;
  readonly #collected: Collected;
  readonly #surroundings: Surroundings;
  readonly #signal: AbortSignal;
  #failures: Failure[] = [];
  #unread: Failure[] = [];
  omitted = 0;

  constructor(
    plan: UsagePlan,
    collected: Collected,
    surroundings: Surroundings,
    signal: AbortSignal,
  ) {
    this.#plan = plan;
    this.#collected = collected;
    this.#surroundings = surroundings;
    this.#signal = signal;
  }

  /** What keeps some of its usages from the list, if anything does. */
  get problem(): { message: string; command: string | null } | null {
    const [failure] = this.#failures;
    if (failure) return { message: failure.message, command: failure.command };
    const [first, ...more] = this.#unread;
    if (!first) return null;
    const files = more.length === 1 ? "file" : "files";
    const others =
      more.length === 0 ? "" : ` (${more.length} more ${files} can't be read.)`;
    return { message: `${first.message}${others}`, command: null };
  }

  /** One question that fails doesn't keep the next from being asked. */
  async run(server: Conversation, limitMs: number): Promise<void> {
    this.#failures = [];
    this.#unread = [];
    const { id } = this.#surroundings.repository;
    for (const question of this.#plan.questions.get(id) as Question[]) {
      try {
        await this.#ask(server, question, limitMs);
      } catch (error) {
        this.#signal.throwIfAborted();
        if (error instanceof Gone) throw error;
        this.#failures.push(asFailure(error));
      }
    }
  }

  async #ask(
    server: Conversation,
    question: Question,
    limitMs: number,
  ): Promise<void> {
    const { file, position } = await this.#declarationIn(
      server,
      question,
      limitMs,
    );
    server.open(file.document);
    const references = () =>
      server.ask({
        method: "textDocument/references",
        params: {
          textDocument: { uri: uriOf(file.document) },
          position,
          // Without it, ty leaves out the imports of the name too.
          context: { includeDeclaration: true },
        },
        answer: locations,
        limitMs,
      });
    const counted = await this.#take(await references(), question, false);
    if (counted.length === 0) return;
    const { language } = this.#plan;
    for (const { path, text } of counted) server.open({ path, language, text });
    const uris = new Set(counted.map(({ uri }) => uri));
    const again = await references();
    await this.#take(
      again.filter(({ uri }) => uris.has(uri)),
      question,
      true,
    );
  }

  async #declarationIn(
    server: Conversation,
    { file: asked, isByName, declared }: Question,
    limitMs: number,
  ): Promise<{ file: OpenedFile; position: Position }> {
    if (asked.path === declared.file.path) return declared;
    const { language } = this.#plan;
    const file = await fileAt(asked, language, this.#surroundings);
    if (!isByName) return { file, position: declared.position };
    const { document } = declared.file;
    const path = namePath(
      await symbolsOf(server, declared.file, limitMs),
      declared.position,
    );
    if (!path) {
      throw new Failure({
        category: "unavailable",
        message: `The language server doesn't say what ${declared.name} in ${document.path} belongs to, so it can't be found in ${asked.path}. Search from a class or a function around it.`,
      });
    }
    const position = findByNamePath(
      await symbolsOf(server, file, limitMs),
      path,
    );
    if (position) return { file, position };
    throw new Failure({
      category: "not-found",
      message: `${asked.path} has nothing named ${path.join(".")}. Install the current version there, then search again.`,
    });
  }

  /**
   * Reads each file once and tells what is in it. Gives those in which the
   * server may count columns or lines in another way than the page, unless it
   * was asked with them open: it counts a byte order mark, or not a CR alone.
   */
  async #take(
    answer: Location[],
    { isByName, declared }: Question,
    isCounted: boolean,
  ): Promise<{ uri: string; path: string; text: string }[]> {
    const uncounted: { uri: string; path: string; text: string }[] = [];
    let ready: Usage[] = [];
    const flush = () => {
      this.#signal.throwIfAborted();
      this.omitted += this.#collected.add(ready);
      ready = [];
    };
    const byUri = Map.groupBy(answer, ({ uri }) => uri);
    for (const [uri, located] of [...byUri].sort(([one], [other]) =>
      one < other ? -1 : 1,
    )) {
      const at = await this.#newIn(uri, located, isByName);
      this.#signal.throwIfAborted();
      if (!at) continue;
      const { file, asNamed, found } = at;
      if (this.#collected.isFullWith(ready.length)) {
        this.omitted += this.#collected.omit(found.map(({ place }) => place));
        continue;
      }
      const text = await this.#textOf(file);
      if (text === undefined) continue;
      if (!isCounted && isMiscounted(text, found, declared.name)) {
        uncounted.push({ uri, path: asNamed, text });
        continue;
      }
      ready = ready.concat(usagesIn(text, found, isByName));
      if (ready.length >= MOST_USAGES_AT_ONCE) flush();
    }
    flush();
    return uncounted;
  }

  /** What a file has that the search didn't know, if it searches there. */
  async #newIn(uri: string, located: Location[], isByName: boolean) {
    const at = await this.#linkedFile(uri);
    if (!at) return null;
    const { repository, path, file, asNamed } = at;
    const found = located
      .map(({ range: { start, end } }) => ({
        range: { start, end },
        place: {
          repository,
          path,
          line: start.line,
          column: start.character,
        },
      }))
      .filter(
        ({ place }) =>
          !this.#isDeclaration(place) && this.#collected.isNew(place, isByName),
      );
    return found.length > 0 ? { file, asNamed, found } : null;
  }

  /** `null` for what is in a library, and for what is in no repository. */
  async #linkedFile(
    uri: string,
  ): Promise<
    | (Pick<Place, "repository" | "path"> & { file: string; asNamed: string })
    | null
  > {
    const asNamed = filePathOf(uri);
    if (asNamed === undefined) return null;
    const file = await standing(asNamed);
    const holder = closestRepository(file, this.#plan.around);
    if (!holder || IN_LIBRARIES.test(asNamed) || IN_LIBRARIES.test(file)) {
      return null;
    }
    return {
      repository: holder.id,
      path: relative(holder.path, file),
      file,
      asNamed,
    };
  }

  /** A server can name a file that is gone, from before it was told. */
  async #textOf(file: string): Promise<string | undefined> {
    const read = await documentAt(file, file, this.#plan.language).catch(
      asFailure,
    );
    if (!(read instanceof Failure)) return read.text;
    if (read.category !== "not-found") this.#unread.push(read);
    return undefined;
  }

  #isDeclaration(place: Place): boolean {
    return this.#plan.declarations.some((each) => keyOf(each) === keyOf(place));
  }
}

type Question = UsageQuestion & { declared: Declared };

interface Located {
  range: Location["range"];
  place: Place;
}

const linesOf = (text: string) => text.split(/\r\n|\r|\n/);

function isMiscounted(text: string, found: Located[], name: string): boolean {
  const lines = linesOf(text);
  const hasCrAlone = /\r(?!\n)/.test(text);
  return found.some(
    ({ range: { start, end } }) =>
      (start.line === 0 || hasCrAlone) &&
      lines[start.line]?.slice(start.character, end.character) !== name,
  );
}

/** Leaves out what the text, which can be newer than the answer, hasn't. */
function usagesIn(text: string, found: Located[], isByName: boolean): Usage[] {
  const lines = linesOf(text);
  return found.flatMap(({ place, range }) => {
    const line = lines[place.line];
    if (line === undefined || place.column >= line.length) return [];
    const isOneLine = range.end.line === range.start.line;
    const end = isOneLine ? range.end.character : line.length;
    const around = lineAround(line, place.column, end);
    return [{ place, ...around, matchedByName: isByName }];
  });
}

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

async function fileAt(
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
