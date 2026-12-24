import { type FSWatcher, lstatSync, type Stats, watch } from "node:fs";
import { lstat } from "node:fs/promises";
import { Failure, isMissing } from "../failure.ts";

const GATHER_MS = 100;
const GATHER_AFTER_BURST_MS = 1_000;

/**
 * macOS drops changes in a burst, of any watched folder, and Node doesn't tell.
 * Bursts of fewer than about 450 lost none when measured.
 */
const MOST_CHANGES_NAMED = 100;

interface Watch {
  changed: Set<string>;
  onChange(paths: string[]): void;
}

const watches = new Set<Watch>();
let changes = 0;
let afterBurst = false;
let gathering: NodeJS.Timeout | undefined;

/**
 * Reports changes as paths relative to `path`, a folder for everything below
 * it, and leaves out Git's own files. `""` is the whole repository: changes can
 * have been lost. The watch is at work when this returns. When the folder is
 * gone, or the system ends the watch, `onEnd` is told why and nothing more is
 * reported. Returns the function that stops watching.
 */
export function watchRepository(
  path: string,
  onChange: (paths: string[]) => void,
  onEnd: (failure: Failure) => void,
  checkMs = 2_000,
): () => void {
  const watched: Watch = { changed: new Set(), onChange };
  const { watcher, folder } = open(path, (_, name) => {
    const file = (name ?? "").normalize("NFC");
    if (!file.split("/").includes(".git")) watched.changed.add(file);
    changes += 1;
    gather();
  });
  reportAllAsChanged();
  watches.add(watched);
  // The system doesn't tell of a folder that moves with one above it.
  let isAnswered = true;
  const checks = setInterval(async () => {
    if (!isAnswered) return;
    isAnswered = false;
    const failure = await lossOf(path, folder);
    isAnswered = true;
    if (failure) end(failure);
  }, checkMs);
  const close = () => {
    if (!watches.delete(watched)) return;
    clearInterval(checks);
    watcher.close();
    reportAllAsChanged();
  };
  const end = (failure: Failure) => {
    if (!watches.has(watched)) return;
    close();
    onEnd(failure);
  };
  watcher.on("error", (error) => end(unwatchable(path, error)));
  return close;
}

/**
 * Says that any watched file can have changed. Node has one stream of changes
 * for all watched folders. It replaces the stream when a watch starts or stops,
 * and what the old one still held is lost.
 */
export function reportAllAsChanged(): void {
  if (watches.size === 0) {
    clearTimeout(gathering);
    gathering = undefined;
    changes = 0;
    afterBurst = false;
    return;
  }
  for (const { changed } of watches) changed.add("");
  gather();
}

function gather(): void {
  const wait = afterBurst ? GATHER_AFTER_BURST_MS : GATHER_MS;
  gathering ??= setTimeout(report, wait);
}

function report(): void {
  gathering = undefined;
  const burst = changes > MOST_CHANGES_NAMED;
  const lossy = burst || afterBurst;
  changes = 0;
  afterBurst = burst;
  // Changes can still be lost after the last one that arrived.
  if (burst) gather();
  for (const { changed, onChange } of watches) {
    const paths = lossy ? [""] : [...changed].sort();
    changed.clear();
    if (paths.length > 0) onChange(paths);
  }
}

function open(
  path: string,
  listener: (event: string, name: string | null) => void,
): { watcher: FSWatcher; folder: Stats } {
  let watcher: FSWatcher | undefined;
  try {
    const folder = lstatSync(path);
    watcher = watch(path, { recursive: true }, listener);
    // A watch starts in the background and misses what changes before that.
    // Closing a later one waits until both have started.
    watch("/").close();
    return { watcher, folder };
  } catch (error) {
    if (watcher) {
      watcher.close();
      reportAllAsChanged();
    }
    throw unwatchable(path, error);
  }
}

async function lossOf(
  path: string,
  { dev, ino }: Stats,
): Promise<Failure | undefined> {
  try {
    const now = await lstat(path);
    if (now.dev === dev && now.ino === ino) return undefined;
    return gone(path, "another folder is in its place");
  } catch (error) {
    return isMissing(error)
      ? gone(path, "it was moved or deleted")
      : unwatchable(path, error);
  }
}

function gone(path: string, reason: string): Failure {
  return new Failure({
    category: "not-found",
    message: `The app no longer follows ${path}: ${reason}. Open the repository again, or locate or unlink it.`,
  });
}

function unwatchable(path: string, error: unknown): Failure {
  return new Failure({
    category: "unavailable",
    message: `The app can't follow the changes in ${path}: ${error}. Make it a folder you can read, then open the repository again.`,
  });
}
