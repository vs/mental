import { type ChildProcess, fork } from "node:child_process";
import { extname, join } from "node:path";
import { Failure } from "../failure.ts";
import { type Limit, startLimit } from "../limit.ts";
import { type Command, type Told, told } from "./watch-messages.ts";

const ANSWER_LIMIT_MS = 120_000;
const RESTART_MS = 60_000;

/** What a test sets to its own. */
interface Settable {
  script?: string;
  /** How long the process may give no sign while it has something to do. */
  answerLimitMs?: number;
  /** A new process that worked for less than this isn't replaced in turn. */
  restartMs?: number;
}

interface Watch {
  path: string;
  onChange(paths: string[]): void;
  onEnd(failure: Failure): void;
  started: PromiseWithResolvers<void>;
  hasStarted: boolean;
}

/**
 * Follows folders in a process of its own, since macOS can block the program
 * that asks it to watch a folder, or to stop, for a minute.
 */
export class Following {
  readonly #settings: Required<Settable>;
  readonly #watches = new Map<number, Watch>();
  #lastWatch = 0;
  #process: WatchProcess | undefined;
  /** Whether the process was started in the place of one that failed. */
  #isReplacement = false;
  #hasEnded = false;

  constructor({
    // The bundled app has both programs as JavaScript, beside each other.
    script = join(
      import.meta.dirname,
      `watch-process${extname(import.meta.filename)}`,
    ),
    answerLimitMs = ANSWER_LIMIT_MS,
    restartMs = RESTART_MS,
  }: Settable = {}) {
    this.#settings = { script, answerLimitMs, restartMs };
  }

  /**
   * Tells of the changes in a folder as `watchRepository` does. `started`
   * settles once the watch is at work, and rejects if it can't be. A new process
   * follows the folder anew when one ends by itself, and then tells of `""`.
   */
  readonly follow = (
    path: string,
    onChange: (paths: string[]) => void,
    onEnd: (failure: Failure) => void,
  ): { started: Promise<void>; stop(): void } => {
    this.#lastWatch += 1;
    const id = this.#lastWatch;
    const started = Promise.withResolvers<void>();
    const watch = { path, onChange, onEnd, started, hasStarted: false };
    this.#watches.set(id, watch);
    this.#ask({ kind: "follow", watch: id, path });
    const stop = () => {
      if (!this.#watches.delete(id)) return;
      started.resolve();
      this.#ask({ kind: "stop", watch: id });
    };
    return { started: started.promise, stop };
  };

  /**
   * Says that any file followed can have changed, without the process. That is
   * asked for a sign, since one that is stuck while it has nothing to do would
   * tell of no change and never be missed.
   */
  readonly reportAllAsChanged = (): void => {
    for (const { onChange } of this.#watches.values()) onChange([""]);
    if (this.#process) this.#ask({ kind: "check" });
  };

  /** Ends the process at once and for good, also while macOS holds it. */
  readonly endFollowing = (): void => {
    this.#hasEnded = true;
    this.#process?.kill();
  };

  #ask(command: Command): void {
    if (this.#hasEnded) return;
    this.#process ??= new WatchProcess(
      this.#settings,
      (message) => this.#hear(message),
      (reason, workedMs) => this.#startAnew(reason, workedMs),
    );
    this.#process.ask(command);
  }

  #hear(message: ToldOfWatch): void {
    const watch = this.#watches.get(message.watch);
    if (!watch) return;
    if (message.kind === "changed") {
      watch.onChange(message.paths);
    } else if (message.kind === "ended") {
      this.#end(message.watch, watch, new Failure(message.error));
    } else {
      if (watch.hasStarted) watch.onChange([""]);
      watch.hasStarted = true;
      watch.started.resolve();
    }
  }

  #startAnew(reason: string, workedMs: number): void {
    if (this.#hasEnded) return;
    this.#process = undefined;
    const isAgain = this.#isReplacement && workedMs < this.#settings.restartMs;
    this.#isReplacement = !isAgain && this.#watches.size > 0;
    for (const [id, watch] of [...this.#watches]) {
      const { path } = watch;
      if (isAgain) this.#end(id, watch, givenUp(path, reason));
      else this.#ask({ kind: "follow", watch: id, path });
    }
  }

  #end(id: number, watch: Watch, failure: Failure): void {
    // What hears of one end can stop another watch.
    if (!this.#watches.delete(id)) return;
    if (watch.hasStarted) watch.onEnd(failure);
    else watch.started.reject(failure);
  }
}

export const { follow, reportAllAsChanged, endFollowing } = new Following();

type ToldOfWatch = Exclude<Told, { kind: "handled" }>;

/**
 * A process that watches folders. One that has something to do and gives no sign
 * for longer than the limit, or says what doesn't fit, is ended. `onEnd` hears
 * once why it ended, and how long it worked: from when it first had done all it
 * was asked until it ended or, if it was stuck by then, last gave a sign or was
 * asked.
 */
class WatchProcess {
  /** How many commands it hasn't handled. */
  #unhandled = 0;
  /** The watches that it has neither started nor ended. */
  readonly #starting = new Set<number>();
  readonly #ended = Promise.withResolvers<string>();
  readonly #answerLimitMs: number;
  readonly #hear: (message: ToldOfWatch) => void;
  readonly #child: ChildProcess | undefined;
  #workingSince: number | undefined;
  #limit: (Limit & { since: number }) | undefined;

  constructor(
    { script, answerLimitMs }: Required<Settable>,
    hear: (message: ToldOfWatch) => void,
    onEnd: (reason: string, workedMs: number) => void,
  ) {
    this.#answerLimitMs = answerLimitMs;
    this.#hear = hear;
    this.#child = this.#start(script);
    void this.#ended.promise.then((reason) => {
      this.#limit?.stop();
      const end = this.#limit?.since ?? performance.now();
      onEnd(reason, end - (this.#workingSince ?? end));
    });
  }

  ask(command: Command): void {
    // While a limit runs, one that is stuck is found without a question, whose
    // answer would only renew the limit.
    if (command.kind === "check" && this.#limit) return;
    this.#unhandled += 1;
    if (command.kind === "follow") this.#starting.add(command.watch);
    if (command.kind === "stop") this.#starting.delete(command.watch);
    if (!this.#limit) this.#awaitSign();
    // One that ended says so by itself, and one that never started has no
    // channel.
    if (this.#child?.connected) this.#child.send(command, () => {});
  }

  kill(): void {
    this.#child?.kill("SIGKILL");
  }

  #start(script: string): ChildProcess | undefined {
    try {
      // It gets none of the app's environment, which can hold secrets.
      const child = fork(script, [], {
        env: {},
        execArgv: [],
        stdio: ["ignore", "ignore", "inherit", "ipc"],
      });
      child.on("message", this.#read);
      child.once("error", (error) => this.#ended.resolve(String(error)));
      child.once("exit", (code, signal) =>
        this.#ended.resolve(`it ended with ${signal ?? `code ${code}`}`),
      );
      return child;
    } catch (error) {
      this.#ended.resolve(String(error));
      return undefined;
    }
  }

  readonly #read = (message: unknown): void => {
    const { data, error } = told.safeParse(message);
    if (!data) {
      this.#fail(`it sent a broken message: ${error.message}`);
      return;
    }
    if (data.kind === "handled") {
      this.#unhandled -= 1;
      this.#renewLimit();
      return;
    }
    if (data.kind !== "changed" && this.#starting.delete(data.watch)) {
      this.#renewLimit();
    }
    this.#hear(data);
  };

  #renewLimit(): void {
    this.#limit?.stop();
    this.#limit = undefined;
    if (this.#unhandled > 0 || this.#starting.size > 0) this.#awaitSign();
    else this.#workingSince ??= performance.now();
  }

  #awaitSign(): void {
    const seconds = this.#answerLimitMs / 1_000;
    const limit = startLimit(this.#answerLimitMs, () =>
      this.#fail(`it didn't answer for ${seconds} s`),
    );
    this.#limit = { ...limit, since: performance.now() };
  }

  /** Waits for no end of a process that macOS holds. */
  #fail(reason: string): void {
    this.#child?.off("message", this.#read);
    this.kill();
    this.#ended.resolve(reason);
  }
}

function givenUp(path: string, reason: string): Failure {
  return new Failure({
    category: "unavailable",
    message: `The app no longer follows the changes in ${path}: the process that watches folders failed, and so did the one started in its place, since ${reason}. Open the repository again to try once more; if that doesn't help, restart the app.`,
  });
}
