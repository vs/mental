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
  /** How long the process may take to answer. */
  answerLimitMs?: number;
  /** An end this soon after another one isn't mended by a new process. */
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
  #lastEnd: number | undefined;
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

  /** Says that any file followed can have changed, without the process. */
  readonly reportAllAsChanged = (): void => {
    for (const { onChange } of this.#watches.values()) onChange([""]);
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
      (reason, hasAnswered) => this.#startAnew(reason, hasAnswered),
    );
    this.#process.ask(command);
  }

  #hear(message: Told): void {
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

  #startAnew(reason: string, hasAnswered: boolean): void {
    if (this.#hasEnded) return;
    this.#process = undefined;
    const before = this.#lastEnd;
    this.#lastEnd = performance.now();
    const isAgain =
      before !== undefined &&
      (!hasAnswered || this.#lastEnd - before < this.#settings.restartMs);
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

/**
 * A process that watches folders. One that keeps an answer longer than the
 * limit, or says what doesn't fit, is ended. `onEnd` hears once why it ended,
 * and whether it had answered anything.
 */
class WatchProcess {
  /** What was last asked about a watch. */
  readonly #unanswered = new Map<number, Command["kind"]>();
  readonly #ended = Promise.withResolvers<string>();
  readonly #answerLimitMs: number;
  readonly #hear: (message: Told) => void;
  readonly #child: ChildProcess | undefined;
  #hasAnswered = false;
  #limit: Limit | undefined;

  constructor(
    { script, answerLimitMs }: Required<Settable>,
    hear: (message: Told) => void,
    onEnd: (reason: string, hasAnswered: boolean) => void,
  ) {
    this.#answerLimitMs = answerLimitMs;
    this.#hear = hear;
    this.#child = this.#start(script);
    void this.#ended.promise.then((reason) => {
      this.#limit?.stop();
      onEnd(reason, this.#hasAnswered);
    });
  }

  ask(command: Command): void {
    this.#unanswered.set(command.watch, command.kind);
    if (!this.#limit) this.#awaitAnswer();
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
    const answered = data.kind === "stopped" ? "stop" : "follow";
    const isAnswer =
      data.kind !== "changed" && this.#unanswered.get(data.watch) === answered;
    if (isAnswer) {
      this.#hasAnswered = true;
      this.#unanswered.delete(data.watch);
      this.#limit?.stop();
      this.#limit = undefined;
      if (this.#unanswered.size > 0) this.#awaitAnswer();
    }
    this.#hear(data);
  };

  #awaitAnswer(): void {
    const seconds = this.#answerLimitMs / 1_000;
    this.#limit = startLimit(this.#answerLimitMs, () =>
      this.#fail(`it didn't answer for ${seconds} s`),
    );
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
    message: `The app no longer follows the changes in ${path}: the process that watches folders ended again soon after it was started anew, since ${reason}. Open the repository again to try once more; if that doesn't help, restart the app.`,
  });
}
