import { pathToFileURL } from "node:url";
import { Failure } from "../failure.ts";
import { cargoMessage } from "../libraries/cargo-message.ts";
import { answerWithin, unlessAborted } from "../limit.ts";
import { type FileChange, gone } from "./changes.ts";
import { type Connection, connect } from "./connection.ts";
import { type Document, Documents } from "./documents.ts";
import { Crash, Gone, lackOf } from "./failures.ts";
import type { Launched } from "./launch.ts";
import {
  initialized,
  type Question,
  readAnswer,
  serverStatus,
} from "./messages.ts";

const MOST_CHARACTERS_SAID = 1_900;
const MOST_LINES_SAID = 20;

export interface ServerLimits {
  readyMs: number;
  /** The largest message it may send. */
  largestBytes: number;
}

/** What can be said to a server until `converse` settles. */
export interface Conversation {
  /** Throws a `Gone` if the server ends before it has answered. */
  ask<T>(question: Question<T>): Promise<T>;
  /** Has the server read this file from the app. */
  open(document: Document): void;
  tellGone(path: string): void;
}

interface Listener {
  onLackChanged(): void;
  /** Told first, so what waits for this server finds the next. */
  onOver(failure: Failure): void;
}

/** One run of a language server, from what its start needs to its end. */
export class Server {
  /** Rejects with what `onOver` is told if it ends before it is ready. */
  readonly ready: Promise<void>;
  /** Settles when nothing of it runs any longer. */
  readonly ended: Promise<unknown>;
  readonly #name: string;
  readonly #limits: ServerLimits;
  readonly #listener: Listener;
  /** Aborted once, with the failure that ended it. */
  readonly #over = new AbortController();
  readonly #gone = Promise.withResolvers<never>();
  #launched: Launched | undefined;
  #connection: Connection | undefined;
  #documents: Documents | undefined;
  #said = "";
  #lack: Failure | null = null;

  constructor(
    name: string,
    launch: (signal: AbortSignal) => Promise<Launched>,
    limits: ServerLimits,
    listener: Listener,
  ) {
    this.#name = name;
    this.#limits = limits;
    this.#listener = listener;
    const launched = launch(this.#over.signal);
    const isSlow = (limit: string) =>
      `${name} wasn't ready within ${limit}. Restart it; if it happens again, look for what keeps the machine busy.`;
    this.ready = answerWithin(limits.readyMs, isSlow, () =>
      Promise.race([
        this.#gone.promise,
        launched.then((running) => this.#prepare(running)),
      ]),
    ).catch((error: unknown) => {
      this.#finish(asReason(name, error));
      return this.#gone.promise;
    });
    this.ready.catch(() => {});
    this.ended = launched.then(
      (running) => {
        if (this.#over.signal.aborted) running.end();
        return running.ended;
      },
      () => {},
    );
  }

  /** What it can't do although it is ready. */
  get lack(): Failure | null {
    return this.#lack;
  }

  /** Calls `talk` once the server is ready, and closes what it opened. */
  async converse<T>(
    talk: (conversation: Conversation) => Promise<T>,
    signal: AbortSignal,
  ): Promise<T> {
    await unlessAborted(signal, () => this.ready);
    const connection = this.#connection as Connection;
    const documents = this.#documents as Documents;
    const closes: (() => void)[] = [];
    let isOver = false;
    const requireGoing = () => {
      if (isOver) throw new Error(`The talk with ${this.#name} is over.`);
    };
    try {
      return await talk({
        ask: async (question) => {
          requireGoing();
          return this.#ask(connection, question, signal);
        },
        open: (document) => {
          requireGoing();
          closes.push(documents.open(document));
        },
        tellGone: (path) => tellChanges(connection, [gone(path)]),
      });
    } finally {
      isOver = true;
      for (const close of closes) close();
    }
  }

  /** One that isn't ready yet may have read the files already. */
  async tellChanges(changes: FileChange[]): Promise<void> {
    await this.ready;
    tellChanges(this.#connection as Connection, changes);
  }

  async #ask<T>(
    connection: Connection,
    { method, params, answer, limitMs }: Question<T>,
    signal: AbortSignal,
  ): Promise<T> {
    const given = await Promise.race([
      this.#gone.promise,
      connection.ask(method, params, limitMs, signal),
    ]);
    return readAnswer(this.#name, method, answer, given);
  }

  end(): void {
    const message = `The app ended ${this.#name}. Try again.`;
    this.#finish(new Gone({ category: "unavailable", message }));
  }

  async #prepare(launched: Launched): Promise<void> {
    this.#over.signal.throwIfAborted();
    this.#launched = launched;
    const { child, root } = launched;
    child.stderr.setEncoding("utf8").on("data", (text: string) => {
      this.#said = (this.#said + text).slice(-2 * MOST_CHARACTERS_SAID);
    });
    launched.ended.then(([code, signal]) =>
      this.#crash(`ended by itself (${signal ?? `exit code ${code}`})`),
    );
    const connection = connect(
      this.#name,
      child,
      this.#limits.largestBytes,
      (what) => this.#crash(`${what}, so the app ended it`),
    );
    this.#connection = connection;
    this.#documents = new Documents(connection.tell);
    await Promise.all([
      launched.loads && this.#untilLoaded(connection, root),
      this.#initialize(connection, launched),
    ]);
  }

  async #initialize(
    connection: Connection,
    { root, capabilities, initializationOptions }: Launched,
  ): Promise<void> {
    const uri = pathToFileURL(root).href;
    const params = {
      processId: process.pid,
      rootUri: uri,
      workspaceFolders: [{ uri, name: root }],
      capabilities,
      initializationOptions,
    };
    const { readyMs } = this.#limits;
    const answer = await connection.ask(
      "initialize",
      params,
      readyMs,
      this.#over.signal,
    );
    readAnswer(this.#name, "initialize", initialized, answer);
    connection.tell("initialized", {});
  }

  #untilLoaded(connection: Connection, root: string): Promise<void> {
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const method = "experimental/serverStatus";
    connection.onNotice(method, (params) => {
      try {
        const status = readAnswer(this.#name, method, serverStatus, params);
        if (!status.quiescent) return;
        if (status.health !== "error") {
          this.#setLack(lackOf(root, status.message));
          return resolve();
        }
        throw new Failure({
          category: "unavailable",
          message: `${this.#name} can't load ${root}: ${status.message?.slice(0, 500) ?? "it doesn't say why"}. Correct that, then restart it.`,
        });
      } catch (error) {
        reject(error);
      }
    });
    return promise;
  }

  #setLack(lack: Failure | null): void {
    const isSame = lack?.message === this.#lack?.message;
    this.#lack = lack;
    if (!isSame) this.#listener.onLackChanged();
  }

  #crash(what: string): void {
    const text = lastWords(this.#said);
    this.#finish(
      new Crash(
        {
          category: "unavailable",
          message: `${this.#name} ${what}. Restart it to go on.`,
        },
        { said: text === null ? null : { by: this.#name, text } },
      ),
    );
  }

  #finish(failure: Failure): void {
    if (this.#over.signal.aborted) return;
    this.#over.abort(failure);
    this.#launched?.end();
    this.#listener.onOver(failure);
    this.#gone.reject(failure);
    this.#connection?.close();
  }
}

function tellChanges({ tell }: Connection, changes: FileChange[]): void {
  tell("workspace/didChangeWatchedFiles", { changes });
}

function asReason(name: string, error: unknown): Failure {
  if (error instanceof Failure) return error;
  const message = `${name} can't be started: ${error}. Restart it; if it happens again, restart the app.`;
  return new Failure({ category: "internal", message });
}

/** Whole lines only: the rest of one could be a password without its URL. */
function lastWords(said: string): string | null {
  const isCut = said.length > MOST_CHARACTERS_SAID;
  const kept = isCut
    ? said.slice(-MOST_CHARACTERS_SAID).replace(/^.*\n?/, "")
    : said;
  return cargoMessage(
    kept.trimEnd().split("\n").slice(-MOST_LINES_SAID).join("\n"),
  );
}
