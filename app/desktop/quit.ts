import type * as Electron from "electron";
import { isWriting } from "./files/atomic.ts";
import { closeNoWatches } from "./files/watch.ts";
import { startLimit } from "./limit.ts";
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
const DISK_LIMIT_MS = 2_000;
const PROGRAMS_LIMIT_MS = 5_000;

/** Ends the app's work and programs, and settles once the programs are gone. */
type Stop = () => Promise<void>;

/** How the app's last words begin when it ends its own process. */
export const ENDED_ITSELF = "Mental ended its own process";

/** What Node calls the requests of `node:fs`. A file handle's close has its own. */
const DISK_REQUEST = /^FSReq|^CloseReq$/;

/**
 * Stops the app's work when it quits. A quitting process waits for each disk
 * request it made, without end if a volume never answers. So the app waits a
 * moment before it quits, and then ends its own process, but never while it
 * writes a file. It also waits a moment for its programs to end.
 */
export function quitWithoutDisk(
  app: Pick<Electron.App, "on" | "quit" | "releaseSingleInstanceLock">,
  stop: Stop,
  limitMs = DISK_LIMIT_MS,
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
    await stopWithDisk(stop, limitMs, waitsForPrograms);
    waitsForPrograms = false;
    waiting = false;
    app.quit();
  });
}

/** Ends an app that can't start, which waits for the disk as a quit does. */
export async function exitWithoutDisk(
  app: Pick<Electron.App, "exit">,
  stop: Stop,
  limitMs = DISK_LIMIT_MS,
): Promise<void> {
  await stopWithDisk(stop, limitMs, true);
  app.exit(1);
}

/** Returns once no disk request or program is left, or ends the process. */
async function stopWithDisk(
  stop: Stop,
  limitMs: number,
  waitsForPrograms: boolean,
): Promise<void> {
  let isEnding = waitsForPrograms && hasPrograms();
  void stopWork(stop).then(() => {
    isEnding = false;
  });
  const limit = startLimit(limitMs);
  const programs = startLimit(PROGRAMS_LIMIT_MS);
  while (isBusy() || (isEnding && programs.left() > 0)) {
    if (isBusy() && limit.left() === 0 && !isWriting()) {
      // Work still going on can have started a program meanwhile.
      void stopWork(stop);
      console.error(
        `${ENDED_ITSELF}, since disk requests were still open after ${limitMs / 1_000} s (${[...new Set(diskRequests())].join(", ")}). If a linked folder is on a network or an external disk, check that disk.`,
      );
      process.kill(process.pid, "SIGKILL");
    }
    await new Promise((resolve) => setTimeout(resolve, CHECK_MS));
  }
  limit.stop();
  programs.stop();
}

/** Never fails: the app quits all the same, and only its log can say why. */
async function stopWork(stop: Stop): Promise<void> {
  closeNoWatches();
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
