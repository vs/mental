import type * as Electron from "electron";
import { isWriting } from "./files/atomic.ts";

const CHECK_MS = 50;

/** What Node calls the requests of `node:fs`. A file handle's close has its own. */
const DISK_REQUEST = /^FSReq|^CloseReq$/;

/**
 * Stops the app's work when it quits. A quitting process waits for each disk
 * request it made, without end if a volume never answers. So the app waits a
 * moment before it quits, and then ends its own process, but never while it
 * writes a file.
 */
export function quitWithoutDisk(
  app: Pick<Electron.App, "on" | "quit">,
  stop: () => void,
  limitMs = 2_000,
): void {
  app.on("quit", stop);
  let waiting = false;
  app.on("will-quit", async (event) => {
    if (!isBusy()) return;
    event.preventDefault();
    if (waiting) return;
    waiting = true;
    stop();
    const start = performance.now();
    while (isBusy()) {
      if (performance.now() - start >= limitMs && !isWriting()) {
        // Work still going on can have started a program meanwhile.
        stop();
        process.kill(process.pid, "SIGKILL");
      }
      await new Promise((resolve) => setTimeout(resolve, CHECK_MS));
    }
    waiting = false;
    app.quit();
  });
}

function isBusy(): boolean {
  return (
    isWriting() ||
    process.getActiveResourcesInfo().some((name) => DISK_REQUEST.test(name))
  );
}
