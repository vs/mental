import assert from "node:assert/strict";
import { relative } from "node:path";
import {
  type Language,
  MOST_USAGES_AT_ONCE,
  type Place,
  type Result,
  type Usage,
} from "../../host/contract.ts";
import { shownName } from "../../host/raw-name.ts";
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
import type { WorkspaceRepository } from "../trust.ts";
import { DISK_MS, type Navigation, symbolsOf, uriOf } from "./asked.ts";
import { originalOf } from "./copies.ts";
import {
  type Declared,
  declaredBy,
  fileAt,
  foundFrom,
  repositoryIn,
} from "./declared.ts";
import { lineAround } from "./line.ts";
import {
  documentAt,
  filePathOf,
  languageOf,
  type OpenedFile,
  placeAt,
  type Surroundings,
  rawPathOf,
} from "./places.ts";
import { planUsages, type UsageQuestion } from "./plan-usages.ts";
import type { Asking } from "./searching.ts";
import { findByNamePath, linesOf } from "./symbols.ts";
import { factsAbout } from "./usage-facts.ts";

/** What to ask of whom, for one search. */
export interface UsagePlan {
  language: Language;
  around: WorkspaceRepository[];
  /** Where F12 goes to: these aren't usages. */
  declarations: Place[];
  /** By repository, in the order to ask them. */
  questions: Map<string, (UsageQuestion & { declared: Declared })[]>;
  problems: Result<"usages.find">["problems"];
  omitsUses: boolean;
}

/** Finds the declaration first. Throws without one whose usages can be found. */
export async function planSearch(
  app: Navigation & { signal: AbortSignal },
  place: Place,
): Promise<UsagePlan> {
  const { found, by } = await foundFrom(app, place);
  if (found.length === 0) {
    throw new Failure({
      category: "not-found",
      message:
        "Nothing says where this is declared, so its usages can't be found. Choose a name that is declared in your code or in a library.",
    });
  }
  const { around, declared } = await declaredBy(by, found, app, place);
  const { diskMs = DISK_MS, caches } = app;
  return answerWithin(diskMs, diskIsSlow, async () => {
    const plan: UsagePlan = {
      language: languageOf(place.path),
      around,
      declarations: declared.map(({ file, position }) =>
        placeAt(file, position),
      ),
      questions: new Map(),
      problems: found.flatMap(({ place, problem }) =>
        problem === null
          ? []
          : [{ repository: place.repository, message: problem, command: null }],
      ),
      omitsUses: false,
    };
    for (const each of declared) {
      const { questions, problems, omitsUses } = await questionsAbout(
        each,
        place.repository,
        {
          repository: repositoryIn(around, each.file.repository),
          around,
          caches,
        },
      );
      plan.problems.push(...problems);
      plan.omitsUses ||= omitsUses;
      for (const question of questions) {
        const { repository } = question;
        const others = plan.questions.get(repository) ?? [];
        const asked = { ...question, declared: each };
        plan.questions.set(repository, [...others, asked]);
      }
    }
    return { ...plan, problems: eachOnce(plan.problems) };
  });
}

/**
 * A name that a function declares is asked for in its own repository and in the
 * asker's: elsewhere, only a parameter can be used, by keyword in Python.
 */
async function questionsAbout(
  { file, position, isLocal }: Declared,
  asker: string,
  surroundings: Surroundings,
): Promise<
  Pick<UsagePlan, "problems" | "omitsUses"> & { questions: UsageQuestion[] }
> {
  const { facts, problems } = await factsAbout(file, surroundings);
  const place = placeAt(file, position);
  const questions = planUsages(place, facts);
  if (!isLocal) return { questions, problems, omitsUses: false };
  const isNear = ({ repository }: { repository: string }) =>
    repository === file.repository || repository === asker;
  // No server says where a parameter is in another copy of its file.
  const near = questions.filter(
    (each) => isNear(each) && each.match === "exact",
  );
  const users = planUsages(place, { ...facts, unsearched: new Set() });
  return {
    questions: near,
    problems: problems.filter(
      (each) => isNear(each) && facts.unsearched.has(each.repository),
    ),
    omitsUses:
      file.document.language === "python" &&
      (users.length > near.length || (await hasOriginal(file, surroundings))),
  };
}

/** Whether an added repository has the source of an installed file. */
async function hasOriginal(
  file: OpenedFile,
  surroundings: Surroundings,
): Promise<boolean> {
  // One that can't be opened is there all the same.
  return (await originalOf(file, surroundings).catch(asFailure)) !== null;
}

/** Several declarations can say the same. */
function eachOnce(problems: UsagePlan["problems"]): UsagePlan["problems"] {
  return [
    ...new Map(problems.map((each) => [JSON.stringify(each), each])).values(),
  ];
}

/** What one search has found so far, in all repositories. */
export class Collected {
  readonly #places = new Map<string, Usage["match"]>();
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
  isNew(place: Place, match: Usage["match"]): boolean {
    const known = this.#places.get(keyOf(place));
    return !known || (known !== "exact" && match === "exact");
  }

  /** Gives how many of them the search has no room for. */
  add(usages: Usage[]): number {
    const told: Usage[] = [];
    let omitted = 0;
    for (const usage of usages) {
      const { place, match } = usage;
      if (!this.isNew(place, match)) continue;
      const isKnown = this.#places.has(keyOf(place));
      if (!isKnown && this.#room === 0) omitted += this.omit([place]);
      else {
        this.#places.set(keyOf(place), match);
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
    for (const place of places) this.#places.set(keyOf(place), "exact");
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
  #failures: Failure[] = [];
  /** By its path, since each question can name the file. */
  #unread = new Map<string, Failure>();
  omitted = 0;

  constructor(
    plan: UsagePlan,
    collected: Collected,
    surroundings: Surroundings,
  ) {
    this.#plan = plan;
    this.#collected = collected;
    this.#surroundings = surroundings;
  }

  /** What keeps some of its usages from the list, if anything does. */
  get problem(): { message: string; command: string | null } | null {
    const [failure] = this.#failures;
    if (failure) return { message: failure.message, command: failure.command };
    const [first, ...more] = this.#unread.values();
    if (!first) return null;
    const files = more.length === 1 ? "file" : "files";
    const others =
      more.length === 0 ? "" : ` (${more.length} more ${files} can't be read.)`;
    return { message: `${first.message}${others}`, command: null };
  }

  /** One question that fails doesn't keep the next from being asked. */
  async run(asking: Asking): Promise<void> {
    this.#failures = [];
    this.#unread.clear();
    const { id } = this.#surroundings.repository;
    const questions = this.#plan.questions.get(id);
    assert(questions, "A repository that is searched has a question.");
    for (const question of questions) {
      try {
        await this.#ask(asking, question);
      } catch (error) {
        asking.signal.throwIfAborted();
        if (error instanceof Gone) throw error;
        this.#failures.push(asFailure(error));
      }
    }
  }

  async #ask(asking: Asking, question: Question): Promise<void> {
    const { server, limitMs, signal } = asking;
    const { file, position } = await this.#declarationIn(asking, question);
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
    const counted = await this.#take(
      await references(),
      question,
      signal,
      false,
    );
    if (counted.length === 0) return;
    const { language } = this.#plan;
    for (const { path, text } of counted) server.open({ path, language, text });
    const uris = new Set(counted.map(({ uri }) => uri));
    const again = await references();
    await this.#take(
      again.filter(({ uri }) => uris.has(uri)),
      question,
      signal,
      true,
    );
  }

  async #declarationIn(
    { server, limitMs }: Asking,
    { file: asked, match, declared }: Question,
  ): Promise<{ file: OpenedFile; position: Position }> {
    if (asked.path === declared.file.path) return declared;
    const { language } = this.#plan;
    const file = await fileAt(asked, language, this.#surroundings);
    if (match === "exact") return { file, position: declared.position };
    const { path } = declared;
    if (path instanceof Failure) throw path;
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
    { match, declared }: Question,
    signal: AbortSignal,
    isCounted: boolean,
  ): Promise<{ uri: string; path: string; text: string }[]> {
    const uncounted: { uri: string; path: string; text: string }[] = [];
    let ready: Usage[] = [];
    const flush = () => {
      signal.throwIfAborted();
      this.omitted += this.#collected.add(ready);
      ready = [];
    };
    const byUri = Map.groupBy(answer, ({ uri }) => uri);
    for (const [uri, located] of [...byUri].sort(([one], [other]) =>
      one < other ? -1 : 1,
    )) {
      const at = await this.#newIn(uri, located, match);
      signal.throwIfAborted();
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
      ready = ready.concat(usagesIn(text, found, match));
      if (ready.length >= MOST_USAGES_AT_ONCE) flush();
    }
    flush();
    return uncounted;
  }

  /** What a file has that the search didn't know, if it searches there. */
  async #newIn(uri: string, located: Location[], match: Usage["match"]) {
    const at = await this.#repositoryFile(uri);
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
          !this.#isDeclaration(place) && this.#collected.isNew(place, match),
      );
    return found.length > 0 ? { file, asNamed, found } : null;
  }

  /** `null` for what is in a library, and for what is in no repository. */
  async #repositoryFile(
    uri: string,
  ): Promise<
    | (Pick<Place, "repository" | "path"> & { file: string; asNamed: string })
    | null
  > {
    const asNamed = filePathOf(uri);
    if (asNamed === undefined) {
      this.#noteRaw(uri);
      return null;
    }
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

  #noteRaw(uri: string): void {
    const path = rawPathOf(uri);
    if (path === undefined || IN_LIBRARIES.test(path)) return;
    if (!closestRepository(path, this.#plan.around)) return;
    const failure = new Failure({
      category: "unavailable",
      message: `The usages in ${shownName(path)} can't be shown, since its name isn't UTF-8. Rename the file, then search again.`,
    });
    this.#unread.set(uri, failure);
  }

  /** A server can name a file that is gone, from before it was told. */
  async #textOf(file: string): Promise<string | undefined> {
    const read = await documentAt(file, file, this.#plan.language).catch(
      asFailure,
    );
    if (!(read instanceof Failure)) return read.text;
    if (read.category !== "not-found") this.#unread.set(file, read);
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
function usagesIn(
  text: string,
  found: Located[],
  match: Usage["match"],
): Usage[] {
  const lines = linesOf(text);
  return found.flatMap(({ place, range }) => {
    const line = lines[place.line];
    if (line === undefined || place.column >= line.length) return [];
    const isOneLine = range.end.line === range.start.line;
    const end = isOneLine ? range.end.character : line.length;
    const around = lineAround(line, place.column, end);
    return [{ place, ...around, match }];
  });
}
