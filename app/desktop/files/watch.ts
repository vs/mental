import { type FSWatcher, lstatSync, type Stats, watch } from "node:fs";
import { lstat } from "node:fs/promises";
import { Failure, isMissing } from "../failure.ts";
import { HIDDEN_FOLDERS } from "./tree.ts";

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
  /** Ends it because the system can't follow the folder. */
  fail(error: unknown): void;
}

const watches = new Set<Watch>();
/** Those started since the last wait. */
const starting = new Set<Watch>();
const closing: FSWatcher[] = [];
let changes = 0;
let afterBurst = false;
let gathering: NodeJS.Timeout | undefined;
let isQuitting = false;

/**
 * Reports changes as paths relative to `path`, a folder for everything below
 * it, and leaves out what Git and `mentalc` keep for themselves. `""` is the
 * whole repository: changes can have been lost. The watch is at work once
 * `awaitWatches` was called. When the folder is gone, or the system ends the
 * watch, `onEnd` is told why and nothing more is reported. Returns the function
 * that stops watching.
 */
export function watchRepository(
  path: string,
  onChange: (paths: string[]) => void,
  onEnd: (failure: Failure) => void,
  checkMs = 2_000,
): () => void {
  const { watcher, folder } = open(path, (_, name) => {
    const file = (name ?? "").normalize("NFC");
    const isHidden = file
      .split("/")
      .some((part) => HIDDEN_FOLDERS.includes(part));
    if (!isHidden) watched.changed.add(file);
    changes += 1;
    gather();
  });
  // The system doesn't tell of a folder that moves with one above it.
  let isAnswered = true;
  const checks = setInterval(async () => {
    if (!isAnswered) return;
    isAnswered = false;
    const failure = await lossOf(path, folder);
    isAnswered = true;
    if (failure) end(failure);
  }, checkMs);
  const stop = () => {
    if (!watches.delete(watched)) return;
    starting.delete(watched);
    clearInterval(checks);
    if (watches.size === 0) forgetChanges();
    closeSoon(watcher);
  };
  const end = (failure: Failure) => {
    if (!watches.has(watched)) return;
    stop();
    onEnd(failure);
  };
  const fail = (error: unknown) => end(unwatchable(path, error));
  const watched: Watch = { changed: new Set(), onChange, fail };
  watches.add(watched);
  starting.add(watched);
  watcher.on("error", fail);
  return stop;
}

/**
 * Waits until every watch is at work. A watch starts in the background and
 * misses what changes before that; closing a later one waits until all have
 * started. That blocks the program, so call it once for many watches.
 */
export function awaitWatches(): void {
  if (isQuitting || starting.size === 0) return;
  const started = [...starting];
  starting.clear();
  try {
    watch("/").close();
  } catch (error) {
    for (const { fail } of started) fail(error);
  }
  reportAsChanged([...watches].filter((each) => !started.includes(each)));
}

/**
 * Leaves every watcher to the end of the process. Closing one waits for macOS,
 * which takes seconds while other programs write a lot, and no time limit of
 * the app could end that wait.
 */
export function closeNoWatches(): void {
  isQuitting = true;
}

/** Closing a watcher blocks the program, so other work runs between two. */
function closeSoon(watcher: FSWatcher): void {
  closing.push(watcher);
  if (closing.length === 1) setImmediate(closeNext);
}

function closeNext(): void {
  if (isQuitting) return;
  closing[0]?.close();
  closing.shift();
  if (closing.length > 0) setImmediate(closeNext);
  else reportAllAsChanged();
}

/**
 * Says that any watched file can have changed. Node has one stream of changes
 * for all watched folders. It replaces the stream when a watch starts or stops,
 * and what the old one still held is lost.
 */
export function reportAllAsChanged(): void {
  reportAsChanged([...watches]);
}

function reportAsChanged(lossy: Watch[]): void {
  for (const { changed } of lossy) changed.add("");
  if (lossy.length > 0) gather();
}

function forgetChanges(): void {
  clearTimeout(gathering);
  gathering = undefined;
  changes = 0;
  afterBurst = false;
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
  try {
    const folder = lstatSync(path);
    return { folder, watcher: watch(path, { recursive: true }, listener) };
  } catch (error) {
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
