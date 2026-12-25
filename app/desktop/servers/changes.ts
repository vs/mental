import { lstat, readdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Language } from "../../host/contract.ts";

/** The numbers that the protocol has for what happened to a file. */
const CREATED = 1;
const CHANGED = 2;
const DELETED = 3;

export interface FileChange {
  uri: string;
  type: number;
}

const IN_CRATE = /\.rs$|^Cargo\.(toml|lock)$/;

/** Large folders that hold no crate of a repository. */
const WITHOUT_CRATES = [".git", "node_modules"];

/** Marks a folder that a program can write again, such as Cargo's `target`. */
const CACHE_TAG = "CACHEDIR.TAG";

/** What to tell a server of each path that changed, was added or is gone. */
export async function changesAt(
  language: Language,
  paths: string[],
): Promise<FileChange[]> {
  const told = await Promise.all(
    paths.map(async (path) => {
      const found = await lstat(path).catch(() => undefined);
      if (!found) return [gone(path)];
      // ty looks at what is there again only after it was gone.
      if (language === "python") return [gone(path), change(path, CREATED)];
      const files = found.isDirectory() ? await filesBelow(path) : [path];
      return files
        .filter((file) => IN_CRATE.test(basename(file)))
        .map((file) => change(file, CHANGED));
    }),
  );
  return told.flat();
}

export function gone(path: string): FileChange {
  return change(path, DELETED);
}

function change(path: string, type: number): FileChange {
  return { uri: pathToFileURL(path).href, type };
}

/**
 * rust-analyzer reads again what it is told of, but nothing below a folder.
 * What the app can't read here, the server can't read either.
 */
async function filesBelow(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { withFileTypes: true }).catch(
    () => [],
  );
  if (entries.some(({ name }) => name === CACHE_TAG)) return [];
  const files = await Promise.all(
    entries.map((entry) => {
      const path = join(folder, entry.name);
      if (!entry.isDirectory()) return [path];
      return WITHOUT_CRATES.includes(entry.name) ? [] : filesBelow(path);
    }),
  );
  return files.flat();
}
