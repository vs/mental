import type { Language, Params, Payload, Result } from "../../host/contract.ts";
import { Failure } from "../failure.ts";
import type { Navigation } from "./asked.ts";
import { repositoryIn } from "./declared.ts";
import {
  AT_ONCE,
  askIn,
  NewestSearch,
  whyNot,
  workThrough,
} from "./searching.ts";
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

/**
 * The app's one search for usages: the next one ends it. Once one is over, the
 * servers are told so, and nothing more of what they find is.
 */
export class UsageSearches {
  readonly #app: Navigation;
  readonly #tell: Tell;
  readonly #limits: Required<SearchLimits>;
  readonly #newest = new NewestSearch(stopped);
  /** The repositories the newest search still searches. */
  #open = new Set<string>();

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
    const signal = this.#newest.begin(id);
    this.#open = new Set();
    const plan = await planSearch({ ...this.#app, signal }, place);
    signal.throwIfAborted();
    const searching = [...plan.questions.keys()];
    this.#open = new Set(searching);
    void this.#run(id, plan, signal);
    const { problems, omitsUses } = plan;
    return { searching, problems, omitsUses };
  }

  cancel(search: string): void {
    this.#newest.cancel(search);
  }

  /** Ends the search for another reason than the page's, which is told. */
  stop(): void {
    const search = this.#newest.end();
    if (search === undefined) return;
    for (const repository of this.#open) {
      this.#tell("usages.finished", {
        search,
        repository,
        problem: whyNot(stopped()),
        omitted: 0,
      });
    }
  }

  async #run(id: string, plan: UsagePlan, signal: AbortSignal): Promise<void> {
    const { mostUsages, atOnce } = this.#limits;
    const open = this.#open;
    const collected = new Collected(mostUsages, (usages) =>
      this.#tell("usages.found", { search: id, usages }),
    );
    const search = async (repository: string) => {
      const found = await this.#searchIn(repository, plan, collected, signal);
      if (signal.aborted) return;
      open.delete(repository);
      this.#tell("usages.finished", { search: id, repository, ...found });
    };
    await workThrough([...open], atOnce[plan.language], signal, search);
  }

  async #searchIn(
    id: string,
    plan: UsagePlan,
    collected: Collected,
    signal: AbortSignal,
  ): Promise<Pick<Payload<"usages.finished">, "problem" | "omitted">> {
    const { language, around } = plan;
    const search = new RepositorySearch(plan, collected, {
      repository: repositoryIn(around, id),
      around,
      caches: this.#app.caches,
    });
    try {
      await askIn(
        { ...this.#app, signal },
        { repository: id, language },
        { limitMs: this.#limits.answerMs, isSlow: serverIsSlow },
        (asking) => search.run(asking),
      );
      return { problem: search.problem, omitted: search.omitted };
    } catch (error) {
      return { problem: whyNot(error), omitted: search.omitted };
    }
  }
}

const stopped = () =>
  new Failure({
    category: "unavailable",
    message:
      "The search was stopped before this repository was finished: the workspace changed. Search again.",
  });

const serverIsSlow = (limit: string) =>
  `The language server didn't give the usages within ${limit}. Search again: it can answer faster once it knows more.`;
