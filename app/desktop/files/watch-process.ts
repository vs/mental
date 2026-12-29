import { asFailure } from "../failure.ts";
import { awaitWatches, watchRepository } from "./watch.ts";
import { command, type Told } from "./watch-messages.ts";

if (!process.send) {
  throw new Error(
    "Only the app can start the process that watches folders. Start the app instead.",
  );
}

const send = process.send.bind(process);
// An app that is gone hears nothing, which `disconnect` deals with.
const tell = (message: Told) => send(message, undefined, undefined, () => {});
/** How to stop each watch. */
const watches = new Map<number, () => void>();
/** Those that `awaitWatches` hasn't waited for. */
const starting = new Set<number>();

process.on("message", (message) => {
  const asked = command.parse(message);
  if (asked.kind === "follow") follow(asked.watch, asked.path);
  else if (asked.kind === "stop") stop(asked.watch);
  tell({ kind: "handled" });
});

// The app is gone. An exit would close the watchers, for which macOS can take
// a minute.
process.on("disconnect", () => process.kill(process.pid, "SIGKILL"));

function follow(watch: number, path: string): void {
  try {
    const stopWatching = watchRepository(
      path,
      (paths) => tell({ kind: "changed", watch, paths }),
      (failure) => tellEnd(watch, failure),
    );
    watches.set(watch, stopWatching);
    starting.add(watch);
    setImmediate(tellStarted);
  } catch (error) {
    tellEnd(watch, error);
  }
}

function stop(watch: number): void {
  watches.get(watch)?.();
  forget(watch);
}

function tellStarted(): void {
  awaitWatches();
  for (const watch of starting) tell({ kind: "started", watch });
  starting.clear();
}

function tellEnd(watch: number, error: unknown): void {
  forget(watch);
  const { category, message } = asFailure(error);
  tell({ kind: "ended", watch, error: { category, message } });
}

function forget(watch: number): void {
  watches.delete(watch);
  starting.delete(watch);
}
