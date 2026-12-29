import type * as Electron from "electron";
import { isWriting, pathsBeingWritten, writesEnded } from "./files/atomic.ts";
import { type Limit, startLimit } from "./limit.ts";
import { hasPrograms } from "./programs.ts";

declare global {
  namespace NodeJS {
    interface Process {
      /** Ends the process at once: Electron has `process.exit` quit the app first. */
      reallyExit(code: number): void;
    }
  }
}

const CHECK_MS = 50;
const PROGRAMS_LIMIT_MS = 5_000;

/**
 * How long a quit waits for reads, counted anew after each save, and for saves
 * before it asks about them.
 */
const LIMITS = { diskMs: 2_000, saveMs: 10_000 };

/** Ends the app's work and programs, and settles once the programs are gone. */
type Stop = () => Promise<void>;

/**
 * Asks whether to go on waiting for the files at `paths` or to quit, which
 * loses every change that isn't saved yet. Once `signal` aborts, nobody needs
 * the answer.
 */
export type AskWhenStuck = (
  paths: string[],
  signal: AbortSignal,
) => Promise<"wait" | "quit">;

/** How the app's last words begin when it ends its own process. */
export const ENDED_ITSELF = "Mental ended its own process";

/** What Node calls the requests of `node:fs`. A file handle's close has its own. */
const DISK_REQUEST = /^FSReq|^CloseReq$/;

/**
 * Stops the app's work when it quits. A quitting process waits for each disk
 * request it made, without end if a volume never answers. So the app waits a
 * moment before it quits, and then ends its own process. While it writes a file
 * it does so only if the user chooses to, who is asked when that takes long. It
 * also waits a moment for its programs to end.
 */
export function quitWithoutDisk(
  app: Pick<Electron.App, "on" | "quit" | "releaseSingleInstanceLock">,
  stop: Stop,
  askWhenStuck: AskWhenStuck,
  limits = LIMITS,
): void {
  app.on("quit", (_event, code) => {
    void stopWork(stop);
    // Chromium would now wait, without a limit, for threads that macOS leaves
    // waiting while other programs keep the processor busy.
    app.releaseSingleInstanceLock();
    process.reallyExit(code);
  });
  let waiting = false;
  let waitsForPrograms = true;
  app.on("will-quit", async (event) => {
    if (!isBusy() && !(waitsForPrograms && hasPrograms())) return;
    event.preventDefault();
    if (waiting) return;
    waiting = true;
    await stopWithDisk(stop, askWhenStuck, limits, waitsForPrograms);
    waitsForPrograms = false;
    waiting = false;
    app.quit();
  });
}

/** Ends an app that can't start, which waits for the disk as a quit does. */
export async function exitWithoutDisk(
  app: Pick<Electron.App, "exit">,
  stop: Stop,
  askWhenStuck: AskWhenStuck,
  limits = LIMITS,
): Promise<void> {
  await stopWithDisk(stop, askWhenStuck, limits, true);
  app.exit(1);
}

/** Returns once no disk request or program is left, or ends the process. */
async function stopWithDisk(
  stop: Stop,
  askWhenStuck: AskWhenStuck,
  { diskMs, saveMs }: typeof LIMITS,
  waitsForPrograms: boolean,
): Promise<void> {
  let isEnding = waitsForPrograms && hasPrograms();
  void stopWork(stop).then(() => {
    isEnding = false;
  });
  let limit = startLimit(diskMs);
  let ended = writesEnded();
  const saves = new StuckSaves(saveMs, askWhenStuck, (paths) =>
    endProcess(
      stop,
      `as you chose while it was still saving ${paths.join(", ")}. Every change that wasn't saved is lost, and what was saved before stays.`,
    ),
  );
  const programs = startLimit(PROGRAMS_LIMIT_MS);
  while (isBusy() || saves.isAsking() || (isEnding && programs.left() > 0)) {
    // The next change can wait for a save to end, and reads before it writes.
    if (writesEnded() !== ended) {
      ended = writesEnded();
      limit.stop();
      limit = startLimit(diskMs);
    }
    if (isBusy() && limit.left() === 0 && !isWriting()) {
      endProcess(
        stop,
        `since disk requests were still open after ${diskMs / 1_000} s (${[...new Set(diskRequests())].join(", ")}). If an added folder is on a network or an external disk, check that disk.`,
      );
    }
    saves.check();
    await new Promise((resolve) => setTimeout(resolve, CHECK_MS));
  }
  limit.stop();
  saves.stop();
  programs.stop();
}

/** Asks about saves that take long, again after each limit, but once at a time. */
class StuckSaves {
  readonly #limitMs: number;
  readonly #ask: AskWhenStuck;
  readonly #quit: (paths: string[]) => void;
  #limit: Limit;
  #question: { paths: string[]; withdrawal: AbortController } | undefined;

  constructor(
    limitMs: number,
    ask: AskWhenStuck,
    quit: (paths: string[]) => void,
  ) {
    this.#limitMs = limitMs;
    this.#ask = ask;
    this.#quit = quit;
    this.#limit = startLimit(limitMs);
  }

  isAsking(): boolean {
    return this.#question !== undefined;
  }

  /** Asks if it is time to, or takes back a question whose files are saved. */
  check(): void {
    const paths = pathsBeingWritten();
    if (this.#question !== undefined) {
      const { paths: asked, withdrawal } = this.#question;
      if (!paths.some((path) => asked.includes(path))) withdrawal.abort();
    } else if (paths.length > 0 && this.#limit.left() === 0) {
      void this.#askAbout(paths);
    }
  }

  stop(): void {
    this.#limit.stop();
  }

  async #askAbout(paths: string[]): Promise<void> {
    const withdrawal = new AbortController();
    this.#question = { paths, withdrawal };
    try {
      const answer = await this.#ask(paths, withdrawal.signal);
      const stuck = pathsBeingWritten().filter((path) => paths.includes(path));
      if (answer === "quit" && stuck.length > 0) this.#quit(stuck);
    } catch (error) {
      console.error(
        `Mental couldn't ask whether to wait for the save of ${paths.join(", ")}: ${error}. It goes on waiting. If a network volume or a disk doesn't answer, connect it again or eject it.`,
      );
    }
    this.#question = undefined;
    this.#limit = startLimit(this.#limitMs);
  }
}

function endProcess(stop: Stop, reason: string): void {
  // Work still going on can have started a program meanwhile.
  void stopWork(stop);
  console.error(`${ENDED_ITSELF}, ${reason}`);
  process.kill(process.pid, "SIGKILL");
}

/** Never fails: the app quits all the same, and only its log can say why. */
async function stopWork(stop: Stop): Promise<void> {
  try {
    await stop();
  } catch (error) {
    console.error(
      `Mental couldn't end all of its work: ${error}. If a program that it started still runs, end it in Activity Monitor.`,
    );
  }
}

function isBusy(): boolean {
  return isWriting() || diskRequests().length > 0;
}

function diskRequests(): string[] {
  return process
    .getActiveResourcesInfo()
    .filter((name) => DISK_REQUEST.test(name));
}
