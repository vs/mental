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
let changes = 0;
let afterBurst = false;
let gathering: NodeJS.Timeout | undefined;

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
    const told = isHidden ? [] : placesOf(file);
    for (const place of told) watched.changed.add(place);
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
    watcher.close();
    reportAsChanged([...watches]);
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
 * The changed path, with the folder above the first name in it that may not be
 * UTF-8, since the path may then name no file: Node gives such a byte as
 * U+FFFD, and a Mac's older disks give it as `%E9`, which a name can also hold.
 */
function placesOf(path: string): string[] {
  const parts = path.split("/");
  const raw = parts.findIndex((part) => /\ufffd|%[89A-F][0-9A-F]/.test(part));
  return raw === -1 ? [path] : [path, parts.slice(0, raw).join("/")];
}

/**
 * Waits until every watch is at work. A watch starts in the background and
 * misses what changes before that; closing a later one waits until all have
 * started. That blocks the program, so call it once for many watches.
 */
export function awaitWatches(): void {
  if (starting.size === 0) return;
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
 * Says that any file of these watches can have changed. Node has one stream of
 * changes for all watched folders. It replaces the stream when a watch starts or
 * stops, and what the old one still held is lost.
 */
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
    message: `The app no longer follows ${path}: ${reason}. Open the repository again, locate it, or remove it from the workspace.`,
  });
}

function unwatchable(path: string, error: unknown): Failure {
  return new Failure({
    category: "unavailable",
    message: `The app can't follow the changes in ${path}: ${error}. Make it a folder you can read, then open the repository again.`,
  });
}
