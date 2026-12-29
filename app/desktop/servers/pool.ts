import { join } from "node:path";
import type { Language, Payload, ServerState } from "../../host/contract.ts";
import { asFailure, Failure } from "../failure.ts";
import { type WorkspaceRepository, requireTrust } from "../trust.ts";
import { changesAt } from "./changes.ts";
import { Crash, Gone, problemOf } from "./failures.ts";
import type { Launched } from "./launch.ts";
import { type Conversation, Server, type ServerLimits } from "./server.ts";

type Statuses = Payload<"servers.changed">;

type ServerKey = Pick<Statuses[number], "repository" | "language">;

type Launchers = Record<
  Language,
  (repository: WorkspaceRepository, signal: AbortSignal) => Promise<Launched>
>;

const NAMES = { python: "ty", rust: "rust-analyzer" } as const;

const LIMITS = {
  readyMs: 120_000,
  idleMs: 600_000,
  /** A list of every use of a common name in a large repository fits. */
  largestBytes: 50_000_000,
  /** rust-analyzer can take 2 GB for one repository, and ty a tenth of that. */
  mostRunning: { python: 8, rust: 3 },
};

interface PoolLimits extends ServerLimits {
  idleMs: number;
  /** So many of a language run before one that nobody needs ends early. */
  mostRunning: Record<Language, number>;
}

/** The place of one repository's server for one language, running or not. */
interface Seat extends ServerKey {
  state: ServerState;
  /** Why it failed, until it is restarted. */
  failure: Failure | null;
  server: Server | undefined;
  /** What the server was started for last. */
  startedFor: WorkspaceRepository | undefined;
  crashedAt: number | undefined;
  /** How many questions and restarts wait for it. */
  waiting: number;
  idle: NodeJS.Timeout | undefined;
  /** When it was last found that nobody needs it. */
  idleSince: number;
}

/**
 * The language servers of all added repositories. One starts when it is first
 * needed, and ends when it wasn't for `idleMs`. If it ends by itself, it starts
 * again once; it fails if that was already so less than `idleMs` ago. While more
 * than `mostRunning` of a language run, those that nobody needs make room.
 */
export class ServerPool {
  readonly #launchers: Launchers;
  readonly #onChanged: (statuses: Statuses) => void;
  readonly #limits: PoolLimits;
  readonly #seats = new Map<string, Seat>();
  readonly #servers = new Set<Server>();
  #kept = new Set<string>();
  #isClosed = false;

  constructor(
    launchers: Launchers,
    onChanged: (statuses: Statuses) => void,
    limits: Partial<PoolLimits> = {},
  ) {
    this.#launchers = launchers;
    this.#onChanged = onChanged;
    this.#limits = { ...LIMITS, ...limits };
  }

  /**
   * Talks with the server of a repository, which starts first if it doesn't run.
   * If it ends meanwhile, `talk` begins again with the next one. Call it between
   * two changes of the workspaces, so that a removal ends what it starts. Once
   * the signal is aborted, it throws its reason, and the server is told to stop.
   */
  async converse<T>(
    repository: WorkspaceRepository,
    language: Language,
    talk: (conversation: Conversation) => Promise<T>,
    signal = new AbortController().signal,
  ): Promise<T> {
    signal.throwIfAborted();
    const seat = this.#seat({ repository: repository.id, language });
    return this.#whileWaiting(seat, async () => {
      for (;;) {
        const server = this.#running(seat, repository);
        try {
          return await server.converse(talk, signal);
        } catch (error) {
          if (!(error instanceof Gone)) throw error;
        }
      }
    });
  }

  /**
   * Those that can be asked now without ending another's server: the ones that
   * run, a ready one first, and as many more as there is room for.
   */
  withRoom<T extends Pick<WorkspaceRepository, "id">>(
    language: Language,
    repositories: T[],
  ): T[] {
    const stateOf = ({ id: repository }: T) =>
      this.#seats.get(keyOf({ repository, language }))?.state ?? "stopped";
    const by = Object.groupBy(repositories, stateOf);
    const { ready = [], loading = [], failed = [], stopped = [] } = by;
    const starting = stopped.slice(0, Math.max(0, this.#roomFor(language)));
    return [...ready, ...loading, ...failed, ...starting];
  }

  /**
   * Tells the servers that run, of any repository, what changed in a folder:
   * they don't notice it, or late. One that ends before it is told needs
   * nothing, since the next reads everything anew.
   */
  tellChanged(folder: string, paths: string[]): void {
    const changed = paths.map((path) => join(folder, path));
    for (const [language, seats] of Map.groupBy(
      [...this.#seats.values()].filter(({ server }) => server),
      ({ language }) => language,
    )) {
      const changes = changesAt(language, changed);
      for (const server of seats.map(({ server }) => server as Server)) {
        changes.then((found) => server.tellChanges(found).catch(() => {}));
      }
    }
  }

  /** Starts it anew, unless it is starting. Settles once it is ready or failed. */
  async restart(
    repository: WorkspaceRepository,
    language: Language,
  ): Promise<void> {
    const seat = this.#seat({ repository: repository.id, language });
    await this.#whileWaiting(seat, async () => {
      if (seat.state !== "loading") this.#clear(seat);
      await this.#running(seat, repository).ready.catch(asFailure);
    });
  }

  /** Tries those again that failed, once what they need has changed. */
  restartFailed(language: Language): void {
    for (const seat of this.#seats.values()) {
      if (seat.language !== language || seat.state !== "failed") continue;
      this.#clear(seat);
      this.#start(seat, seat.startedFor as WorkspaceRepository);
      this.#restIfIdle(seat);
    }
  }

  /** Lets these servers run on without a question, and no others. */
  keep(servers: ServerKey[]): void {
    const before = this.#kept;
    this.#kept = new Set(servers.map(keyOf));
    for (const [key, seat] of this.#seats) {
      if (before.has(key) !== this.#kept.has(key)) this.#restIfIdle(seat);
    }
    this.#tell();
  }

  /** Starts a server that is kept and doesn't run, but not one that failed. */
  startKept(repository: WorkspaceRepository, language: Language): void {
    const key = { repository: repository.id, language };
    if (!this.#kept.has(keyOf(key))) return;
    const seat = this.#seat(key);
    if (seat.state === "stopped") this.#running(seat, repository);
  }

  /** Ends the servers of a repository that is removed or located. */
  forget(repository: string): void {
    for (const [key, seat] of this.#seats) {
      if (seat.repository !== repository) continue;
      this.#seats.delete(key);
      seat.server?.end();
      this.#tell();
    }
  }

  /** Ends every server for good, and settles when none runs. */
  async stopAll(): Promise<void> {
    this.#isClosed = true;
    for (const { repository } of this.#seats.values()) this.forget(repository);
    await Promise.all([...this.#servers].map(({ ended }) => ended));
  }

  async #whileWaiting<T>(seat: Seat, work: () => Promise<T>): Promise<T> {
    seat.waiting += 1;
    clearTimeout(seat.idle);
    try {
      return await work();
    } finally {
      seat.waiting -= 1;
      this.#restIfIdle(seat);
    }
  }

  #restIfIdle(seat: Seat): void {
    clearTimeout(seat.idle);
    if (this.#isNeeded(seat)) return;
    seat.idleSince = performance.now();
    seat.idle = setTimeout(() => seat.server?.end(), this.#limits.idleMs);
  }

  #isNeeded(seat: Seat): boolean {
    return seat.waiting > 0 || this.#kept.has(keyOf(seat));
  }

  #runningOf(language: Language): Seat[] {
    return [...this.#seats.values()].filter(
      (seat) => seat.server && seat.language === language,
    );
  }

  /** Below 0 while more run than there is room for. */
  #roomFor(language: Language): number {
    return (
      this.#limits.mostRunning[language] - this.#runningOf(language).length
    );
  }

  #makeRoom(language: Language): void {
    const tooMany = 1 - this.#roomFor(language);
    const unneeded = this.#runningOf(language)
      .filter((seat) => !this.#isNeeded(seat))
      .sort((one, other) => one.idleSince - other.idleSince);
    for (const { server } of unneeded.slice(0, Math.max(0, tooMany))) {
      (server as Server).end();
    }
  }

  #seat(key: ServerKey): Seat {
    const found = this.#seats.get(keyOf(key));
    if (found) return found;
    const { repository, language } = key;
    const seat: Seat = {
      repository,
      language,
      state: "stopped",
      failure: null,
      server: undefined,
      startedFor: undefined,
      crashedAt: undefined,
      waiting: 0,
      idle: undefined,
      idleSince: 0,
    };
    if (!this.#isClosed) this.#seats.set(keyOf(key), seat);
    return seat;
  }

  #isForgotten(seat: Seat): boolean {
    return this.#seats.get(keyOf(seat)) !== seat;
  }

  #running(seat: Seat, repository: WorkspaceRepository): Server {
    if (this.#isForgotten(seat)) {
      throw new Failure({
        category: "unavailable",
        message: `${NAMES[seat.language]} was ended in ${repository.path}, which was removed from the workspace or located somewhere else, or the app quits. Open the file again.`,
      });
    }
    if (seat.failure) throw seat.failure;
    if (seat.server) return seat.server;
    if (seat.language === "rust") requireTrust(repository);
    return this.#start(seat, repository);
  }

  #start(seat: Seat, repository: WorkspaceRepository): Server {
    this.#makeRoom(seat.language);
    const server = new Server(
      NAMES[seat.language],
      (signal) => this.#launchers[seat.language](repository, signal),
      this.#limits,
      {
        onLackChanged: () => this.#change(seat, seat.state),
        onOver: (failure) => this.#ended(seat, repository, failure),
      },
    );
    this.#servers.add(server);
    server.ended.then(() => this.#servers.delete(server));
    server.ready.then(
      () => this.#change(seat, "ready"),
      () => {},
    );
    seat.server = server;
    seat.startedFor = repository;
    this.#change(seat, "loading");
    return server;
  }

  #ended(seat: Seat, repository: WorkspaceRepository, failure: Failure): void {
    seat.server = undefined;
    if (failure instanceof Crash) {
      const now = performance.now();
      const last = seat.crashedAt;
      seat.crashedAt = now;
      if (last === undefined || now - last >= this.#limits.idleMs) {
        this.#start(seat, repository);
        return;
      }
    } else if (failure instanceof Gone) {
      this.#change(seat, "stopped");
      return;
    }
    seat.failure = failure;
    this.#change(seat, "failed");
  }

  /** Ends its server, and has nothing count of what happened to it. */
  #clear(seat: Seat): void {
    seat.server?.end();
    seat.failure = null;
    seat.crashedAt = undefined;
  }

  #change(seat: Seat, state: ServerState): void {
    seat.state = state;
    if (!this.#isForgotten(seat)) this.#tell();
  }

  #tell(): void {
    this.#onChanged(
      [...this.#seats.values()].map(
        ({ repository, language, state, failure, server }) => {
          const lack = state === "ready" ? server?.lack : null;
          const problem = failure ?? lack;
          return {
            repository,
            language,
            state,
            problem: problem ? problemOf(problem) : null,
          };
        },
      ),
    );
  }
}

function keyOf({ repository, language }: ServerKey): string {
  return `${repository} ${language}`;
}
