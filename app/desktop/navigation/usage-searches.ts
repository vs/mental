import type { Language, Params, Payload, Result } from "../../host/contract.ts";
import { Failure } from "../failure.ts";
import { answerWithin, diskIsSlow } from "../limit.ts";
import { Gone } from "../servers/failures.ts";
import { DISK_MS, type Navigation } from "./asked.ts";
import { repositoryIn } from "./declared.ts";
import {
  Collected,
  planSearch,
  RepositorySearch,
  type UsagePlan,
} from "./usages.ts";

export interface SearchLimits {
  /** How long each repository has, once its server is ready. */
  answerMs?: number;
  mostUsages?: number;
  /** How many repositories one search asks at the same time. */
  atOnce?: Record<Language, number>;
}

type Tell = <E extends "usages.found" | "usages.finished">(
  event: E,
  payload: Payload<E>,
) => void;

/** More than anyone reads, and little enough for the page to hold. */
const MOST_USAGES = 10_000;

/** rust-analyzer can take 1.8 GB for one repository, ty a tenth of it. */
const AT_ONCE = { python: 4, rust: 2 };

interface Search {
  id: string;
  over: AbortController;
  /** The repositories that aren't finished. */
  open: Set<string>;
}

/**
 * The app's one search for usages: the next one ends it. Once one is over, the
 * servers are told so, and nothing more of what they find is.
 */
export class UsageSearches {
  readonly #app: Navigation;
  readonly #tell: Tell;
  readonly #limits: Required<SearchLimits>;
  #current: Search | undefined;

  constructor(
    app: Navigation,
    tell: Tell,
    {
      answerMs = 60_000,
      mostUsages = MOST_USAGES,
      atOnce = AT_ONCE,
    }: SearchLimits = {},
  ) {
    this.#app = app;
    this.#tell = tell;
    this.#limits = { answerMs, mostUsages, atOnce };
  }

  /** Settles once it is known whom to ask, and goes on after that. */
  async find({
    search: id,
    place,
  }: Params<"usages.find">): Promise<Result<"usages.find">> {
    this.#end();
    const search = { id, over: new AbortController(), open: new Set<string>() };
    this.#current = search;
    const { signal } = search.over;
    const plan = await planSearch({ ...this.#app, signal }, place);
    signal.throwIfAborted();
    const searching = [...plan.questions.keys()];
    search.open = new Set(searching);
    void this.#run(search, plan);
    const { problems, omitsKeywords } = plan;
    return { searching, problems, omitsKeywords };
  }

  cancel(search: string): void {
    if (this.#current?.id === search) this.#end();
  }

  /** Ends the search for another reason than the page's, which is told. */
  stop(): void {
    const search = this.#current;
    this.#end();
    for (const repository of search?.open ?? []) {
      const { message } = stopped();
      this.#tell("usages.finished", {
        search: (search as Search).id,
        repository,
        problem: { message, command: null },
        omitted: 0,
      });
    }
  }

  #end(): void {
    this.#current?.over.abort(stopped());
    this.#current = undefined;
  }

  async #run({ id, over, open }: Search, plan: UsagePlan): Promise<void> {
    const { signal } = over;
    const { mostUsages, atOnce } = this.#limits;
    const collected = new Collected(mostUsages, (usages) =>
      this.#tell("usages.found", { search: id, usages }),
    );
    const waiting = plan.questions.keys();
    const work = async () => {
      for (const repository of waiting) {
        const { problem, omitted } = await this.#searchIn(
          repository,
          plan,
          collected,
          signal,
        );
        if (signal.aborted) return;
        open.delete(repository);
        this.#tell("usages.finished", {
          search: id,
          repository,
          problem,
          omitted,
        });
      }
    };
    await Promise.all(Array.from({ length: atOnce[plan.language] }, work));
  }

  async #searchIn(
    id: string,
    plan: UsagePlan,
    collected: Collected,
    signal: AbortSignal,
  ): Promise<Pick<Payload<"usages.finished">, "problem" | "omitted">> {
    const { store, servers, caches, diskMs = DISK_MS } = this.#app;
    const { language, around } = plan;
    const { answerMs } = this.#limits;
    const late = new AbortController();
    const over = AbortSignal.any([signal, late.signal]);
    const search = new RepositorySearch(
      plan,
      collected,
      { repository: repositoryIn(around, id), around, caches },
      over,
    );
    try {
      const { talk } = await answerWithin(diskMs, diskIsSlow, () =>
        store.withRepository(id, (repository) => ({
          talk: servers.converse(
            repository,
            language,
            (server) =>
              answerWithin(answerMs, serverIsSlow, () =>
                search.run(server, answerMs),
              ).catch((error: unknown) => {
                if (!(error instanceof Gone)) late.abort(error);
                throw error;
              }),
            over,
          ),
        })),
      );
      await talk;
      return { problem: search.problem, omitted: search.omitted };
    } catch (error) {
      const { message, command } =
        error instanceof Failure ? error : broken(error);
      return { problem: { message, command }, omitted: search.omitted };
    }
  }
}

const stopped = () =>
  new Failure({
    category: "unavailable",
    message:
      "The search was stopped before this repository was finished: the workspace changed. Search again.",
  });

/** A mistake of the app's: without it, the page would wait for this one. */
const broken = (error: unknown) =>
  new Failure({
    category: "internal",
    message: `The search failed: ${error}\nTry again; if it fails again, restart the app.`,
  });

const serverIsSlow = (limit: string) =>
  `The language server didn't give the usages within ${limit}. Search again: it can answer faster once it knows more.`;
