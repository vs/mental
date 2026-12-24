import { type FSWatcher, lstatSync, type Stats, watch } from "node:fs";
import { lstat } from "node:fs/promises";
import { Failure, isMissing } from "../failure.ts";

const GATHER_MS = 100;

/**
 * Reports changes as paths relative to `path`, `""` for the folder itself, and
 * leaves out Git's own files. When the folder is gone, or the system ends the
 * watch, `onEnd` is told why and nothing more is reported. Returns the function
 * that stops watching.
 */
export function watchRepository(
  path: string,
  onChange: (paths: string[]) => void,
  onEnd: (failure: Failure) => void,
  checkMs = 2_000,
): () => void {
  let closed = false;
  const changed = new Set<string>();
  let gathering: NodeJS.Timeout | undefined;
  const { watcher, folder } = open(path, (_, name) => {
    const file = (name ?? "").normalize("NFC");
    if (closed || file.split("/").includes(".git")) return;
    changed.add(file);
    gathering ??= setTimeout(() => {
      gathering = undefined;
      const paths = [...changed].sort();
      changed.clear();
      onChange(paths);
    }, GATHER_MS);
  });
  // The system doesn't tell of a folder that moves with one above it.
  const checks = setInterval(async () => {
    const failure = await lossOf(path, folder);
    if (failure) end(failure);
  }, checkMs);
  const close = () => {
    if (closed) return;
    closed = true;
    clearInterval(checks);
    clearTimeout(gathering);
    watcher.close();
  };
  const end = (failure: Failure) => {
    if (closed) return;
    close();
    onEnd(failure);
  };
  watcher.on("error", (error) => end(unwatchable(path, error)));
  return close;
}

function open(
  path: string,
  listener: (event: string, name: string | null) => void,
): { watcher: FSWatcher; folder: Stats } {
  try {
    const folder = lstatSync(path);
    return { watcher: watch(path, { recursive: true }, listener), folder };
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
