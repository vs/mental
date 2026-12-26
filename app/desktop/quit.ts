import type * as Electron from "electron";
import { isWriting } from "./files/atomic.ts";
import { startLimit } from "./limit.ts";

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

/** How the app's last words begin when it ends its own process. */
export const ENDED_ITSELF = "Mental ended its own process";

/** What Node calls the requests of `node:fs`. A file handle's close has its own. */
const DISK_REQUEST = /^FSReq|^CloseReq$/;

/**
 * Stops the app's work when it quits. A quitting process waits for each disk
 * request it made, without end if a volume never answers. So the app waits a
 * moment before it quits, and then ends its own process, but never while it
 * writes a file.
 */
export function quitWithoutDisk(
  app: Pick<Electron.App, "on" | "quit" | "releaseSingleInstanceLock">,
  stop: () => void,
  limitMs = DISK_LIMIT_MS,
): void {
  app.on("quit", (_event, code) => {
    stop();
    // Chromium would now wait, without a limit, for threads that macOS leaves
    // waiting while other programs keep the processor busy.
    app.releaseSingleInstanceLock();
    process.reallyExit(code);
  });
  let waiting = false;
  app.on("will-quit", async (event) => {
    if (!isBusy()) return;
    event.preventDefault();
    if (waiting) return;
    waiting = true;
    await stopWithDisk(stop, limitMs);
    waiting = false;
    app.quit();
  });
}

/** Ends an app that can't start, which waits for the disk as a quit does. */
export async function exitWithoutDisk(
  app: Pick<Electron.App, "exit">,
  stop: () => void,
  limitMs = DISK_LIMIT_MS,
): Promise<void> {
  await stopWithDisk(stop, limitMs);
  app.exit(1);
}

/** Returns once no disk request is left, or ends the process. */
async function stopWithDisk(stop: () => void, limitMs: number): Promise<void> {
  stop();
  const limit = startLimit(limitMs);
  while (isBusy()) {
    if (limit.left() === 0 && !isWriting()) {
      // Work still going on can have started a program meanwhile.
      stop();
      console.error(
        `${ENDED_ITSELF}, since disk requests were still open after ${limitMs / 1_000} s (${[...new Set(diskRequests())].join(", ")}). If a linked folder is on a network or an external disk, check that disk.`,
      );
      process.kill(process.pid, "SIGKILL");
    }
    await new Promise((resolve) => setTimeout(resolve, CHECK_MS));
  }
  limit.stop();
}

function isBusy(): boolean {
  return isWriting() || diskRequests().length > 0;
}

function diskRequests(): string[] {
  return process
    .getActiveResourcesInfo()
    .filter((name) => DISK_REQUEST.test(name));
}
