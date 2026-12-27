import { setTimeout as pause } from "node:timers/promises";
import {
  type EventName,
  type Language,
  MOST_NAMES,
  type NamedPlace,
  type Params,
  type Payload,
} from "../../host/contract.ts";
import { answerWithin, diskIsSlow } from "../limit.ts";
import type { WorkspaceRepository } from "../trust.ts";
import { requirePresent } from "../workspaces.ts";
import { DISK_MS, type Navigation } from "./asked.ts";
import { type FileNames, ownFiles } from "./file-names.ts";
import { type NamedSymbol, rankFiles, rankSymbols } from "./search.ts";
import {
  AT_ONCE,
  askIn,
  NewestSearch,
  stopped,
  whyNot,
  workThrough,
} from "./searching.ts";
import { type Names, symbolsIn } from "./symbol-names.ts";
import { refusalOf } from "./usage-facts.ts";

type Told = Payload<"names.found">;
type Tell = (event: Extract<EventName, "names.found">, payload: Told) => void;

interface NameLimits {
  /** How long a server that is ready has. */
  answerMs: number;
  /** How long the user pauses before a server is ended to start another. */
  pauseMs: number;
}

const LIMITS: NameLimits = { answerMs: 10_000, pauseMs: 1_000 };

/** Letters that rust-analyzer takes for a wish, or that are in no name. */
const NOT_IN_NAMES = /[\s#*]/gu;

/** More at once make Git's lists no faster. */
const LISTS_AT_ONCE = 4;

/** The app's one search by name: the next one ends it, as `cancel` does. */
export class NameSearches {
  readonly #app: Navigation;
  readonly #files: FileNames;
  readonly #tell: Tell;
  readonly #limits: NameLimits;
  readonly #newest = new NewestSearch();
  #found: Pick<FoundNames<NamedPlace>, "stop"> | undefined;

  constructor(
    app: Navigation,
    files: FileNames,
    tell: Tell,
    limits: Partial<NameLimits> = {},
  ) {
    this.#app = app;
    this.#files = files;
    this.#tell = tell;
    this.#limits = { ...LIMITS, ...limits };
  }

  /** Settles once it is known where to look. */
  async search(asked: Params<"names.search">): Promise<void> {
    const signal = this.#newest.begin(asked.search);
    this.#found = undefined;
    const { store, diskMs = DISK_MS } = this.#app;
    const around = await answerWithin(diskMs, diskIsSlow, () =>
      store.repositoriesOf(asked.workspace),
    );
    signal.throwIfAborted();
    if (asked.what === "files") this.#searchFiles(asked, around, signal);
    else this.#searchSymbols(asked, around, signal);
  }

  cancel(search: string): void {
    this.#newest.cancel(search);
  }

  /** Ends the search for another reason than the page's, which is told. */
  stop(): void {
    if (this.#newest.end() !== undefined) this.#found?.stop();
  }

  #searchFiles(
    { search, query }: Params<"names.search">,
    around: WorkspaceRepository[],
    signal: AbortSignal,
  ): void {
    const rank = (files: NamedPlace[]) =>
      rankFiles(
        query,
        files.map(({ place }) => place),
      ).map(asFile);
    const found = new FoundNames(search, rank, this.#tell, signal);
    this.#found = found;
    const { diskMs = DISK_MS } = this.#app;
    const look = async (
      repository: WorkspaceRepository,
    ): Promise<Names<NamedPlace>> => {
      requirePresent(repository);
      const list = this.#files.of(repository);
      const listed = await answerWithin(diskMs, diskIsSlow, () => list).catch(
        (error: unknown) => {
          if (!signal.aborted) this.#files.drop(repository.id, list);
          throw error;
        },
      );
      signal.throwIfAborted();
      const files = ownFiles(listed, repository, around).map((path) => ({
        repository: repository.id,
        path,
      }));
      const ranked = rankFiles(query, files);
      const best = ranked
        .slice(0, MOST_NAMES)
        .map((file) => asFile({ ...file, line: 0, column: 0 }));
      return { best, count: ranked.length, isCut: false };
    };
    found.waitFor(around);
    found.tell();
    void workThrough(around, LISTS_AT_ONCE, signal, (each) =>
      found.take(each, () => look(each)),
    );
  }

  #searchSymbols(
    { search, query }: Params<"names.search">,
    around: WorkspaceRepository[],
    signal: AbortSignal,
  ): void {
    const letters = query.replaceAll(NOT_IN_NAMES, "");
    const found = new FoundNames<NamedSymbol>(
      search,
      rankSymbols,
      this.#tell,
      signal,
    );
    this.#found = found;
    const refused = new Set<WorkspaceRepository>();
    for (const repository of around) {
      const refusal = refusalOf(repository, "rust");
      if (!refusal) continue;
      refused.add(repository);
      found.fail(repository, refusal, repository.state === "present");
    }
    const ask = async (language: Language, asked: WorkspaceRepository[]) => {
      const { servers } = this.#app;
      const { answerMs, pauseMs } = this.#limits;
      const paused = pause(pauseMs, undefined, { signal }).catch(() => {});
      const askEach = (some: WorkspaceRepository[]) =>
        workThrough(some, AT_ONCE[language], signal, (repository) =>
          found.take(repository, () =>
            askIn(
              { ...this.#app, signal },
              { repository: repository.id, language },
              { limitMs: answerMs, isSlow: serverIsSlow },
              (asking) =>
                symbolsIn(
                  asking,
                  { language, repository, asked, around },
                  letters,
                ),
            ),
          ),
        );
      const now = servers.withRoom(language, asked);
      await askEach(now);
      await paused;
      await askEach(asked.filter((each) => !now.includes(each)));
    };
    const asks = LANGUAGES.map((language) => ({
      language,
      asked: around.filter(
        (each) =>
          letters !== "" &&
          each.languages.includes(language) &&
          !(language === "rust" && refused.has(each)),
      ),
    }));
    for (const { asked } of asks) found.waitFor(asked);
    found.tell();
    for (const { language, asked } of asks) void ask(language, asked);
  }
}

const LANGUAGES: Language[] = ["python", "rust"];

const asFile = (place: NamedPlace["place"]): NamedPlace => ({
  place,
  symbol: null,
});

/** What a search has found so far, told anew each time there is more. */
class FoundNames<Name extends NamedPlace> {
  readonly #search: string;
  readonly #rank: (names: Name[]) => Name[];
  readonly #tell: Tell;
  readonly #signal: AbortSignal;
  #waiting: string[] = [];
  readonly #problems: Told["problems"] = [];
  #best: Name[] = [];
  #count = 0;
  #isCut = false;

  constructor(
    search: string,
    rank: (names: Name[]) => Name[],
    tell: Tell,
    signal: AbortSignal,
  ) {
    this.#search = search;
    this.#rank = rank;
    this.#tell = tell;
    this.#signal = signal;
  }

  /** A repository with two languages is waited for twice. */
  waitFor(repositories: WorkspaceRepository[]): void {
    this.#waiting.push(...repositories.map(({ id }) => id));
  }

  fail(
    { id }: Pick<WorkspaceRepository, "id">,
    error: unknown,
    asksTrust = false,
  ): void {
    this.#problems.push({ repository: id, ...whyNot(error), asksTrust });
  }

  async take(
    repository: WorkspaceRepository,
    look: () => Promise<Names<Name>>,
  ): Promise<void> {
    try {
      const { best, count, isCut } = await look();
      this.#best = this.#rank([...this.#best, ...best]).slice(0, MOST_NAMES);
      this.#count += count;
      this.#isCut ||= isCut;
    } catch (error) {
      this.fail(repository, error);
    }
    if (this.#signal.aborted) return;
    this.#waiting.splice(this.#waiting.indexOf(repository.id), 1);
    this.tell();
  }

  /** Each repository that is still waited for is one that failed. */
  stop(): void {
    const unfinished = new Set(this.#waiting);
    if (unfinished.size === 0) return;
    this.#waiting = [];
    for (const id of unfinished) this.fail({ id }, stopped());
    this.tell();
  }

  tell(): void {
    this.#tell("names.found", {
      search: this.#search,
      results: this.#best,
      more: this.#count - this.#best.length,
      isCut: this.#isCut,
      waiting: [...new Set(this.#waiting)],
      problems: [...this.#problems],
    });
  }
}

const serverIsSlow = (limit: string) =>
  `The language server didn't find the symbols within ${limit}. Search again: it can answer faster once it knows more.`;
