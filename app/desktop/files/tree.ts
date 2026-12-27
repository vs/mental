import type { Stats } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Repository } from "../../host/contract.ts";
import { nameFrom, shownName } from "../../host/raw-name.ts";
import { isRefused, onDisk } from "../disk-names.ts";
import { Failure, isMissing } from "../failure.ts";
import { STEP_MS, startLimit } from "../limit.ts";
import { type RunResult, run, userEnvironment } from "../programs.ts";

/** Left out of a folder that Git doesn't manage, whose rules are unknown. */
const GENERATED_FOLDERS = [".venv", "target", "node_modules"];

/** What Git and mentalc keep for themselves in a repository. */
export const HIDDEN_FOLDERS = [".git", ".mental"];

/** Parts of a path that no file of a repository has. */
const REFUSED_PARTS = ["", ".", "..", ...HIDDEN_FOLDERS];

/** More at once make the list of a large repository no faster, but larger. */
const LOOKS_AT_ONCE = 1_000;

export const LIST_LIMIT_MS = 30_000;

/** What the steps of one list share. */
interface Listing {
  /** The environment of each Git that runs. */
  env: NodeJS.ProcessEnv;
  /**
   * Gives the milliseconds that are left, and throws when none are or when
   * what asked for the list has ended.
   */
  timeLeft(): number;
}

/**
 * The repository's files without the ones Git ignores or `mentalc` writes, as
 * paths relative to it in the order of their UTF-16 code units, accents
 * composed (NFC). A symbolic link is listed as a file and not followed. A
 * tracked file is listed also when its disk can't hold a name like that.
 */
export async function listFiles(
  { path }: Pick<Repository, "path">,
  limitMs = LIST_LIMIT_MS,
  signal?: AbortSignal,
): Promise<string[]> {
  const env = await gitEnvironment();
  const limit = startLimit(limitMs);
  const timeLeft = () => {
    signal?.throwIfAborted();
    if (limit.left() > 0) return limit.left();
    throw new Failure({
      category: "unavailable",
      message: `Listing the files of ${path} took longer than ${limitMs / 1000} s, so the app ended it. Try again; if it happens again, run git status there in a terminal to see why, or add a smaller folder instead.`,
    });
  };
  try {
    const listing = { env, timeLeft };
    let files = await listWithGit(path, listing);
    if (files.length === 0 && !(await look(join(path, ".git")))) {
      // A repository around the folder can ignore all of it.
      files = await walk(path, listing);
    }
    return [...new Set(files.map((file) => file.normalize("NFC")))].sort();
  } finally {
    limit.stop();
  }
}

async function listWithGit(
  folder: string,
  listing: Listing,
): Promise<string[]> {
  // shortcut: lists what Git ignores there, until a program can be started in a
  // folder whose name isn't UTF-8.
  if (!folder.isWellFormed()) return walk(folder, listing);
  const { code, stdout, stderr } = await runGit(folder, listing);
  if (/^fatal: not a git repository \(or any /m.test(stderr)) {
    return walk(folder, listing);
  }
  if (code !== 0 || stderr.includes("could not open directory")) {
    throw new Failure({
      category: "unavailable",
      message: `Git can't list the files of ${folder}:\n${stderr.trim()}\nCorrect what Git names (a folder that can't be opened can also go into .gitignore), then list the files again.`,
    });
  }
  // Git tells no more of a submodule whose own .git is no repository.
  if (stdout === "./\0") return walk(folder, listing);
  const isWithin = withinFolder(folder);
  const entries = stdout
    .split("\0")
    .slice(0, -1)
    .map((printed) => printed.replace(/\/$/, ""));
  const lists: string[][] = [];
  for (let start = 0; start < entries.length; start += LOOKS_AT_ONCE) {
    const group = entries.slice(start, start + LOOKS_AT_ONCE);
    const looked = await Promise.all(
      group.map(async (entry) => {
        if (!(await isWithin(entry))) return { entry, isListed: false };
        const found = await look(join(folder, entry));
        const isListed =
          found !== undefined || (await isRefused(folder, entry));
        return { entry, isListed, isFolder: found?.isDirectory() };
      }),
    );
    listing.timeLeft();
    for (const { entry, isListed, isFolder } of looked) {
      if (!isListed) continue;
      // Git gives a submodule or a repository inside this one as a folder.
      lists.push(
        isFolder
          ? below(entry, await listWithGit(join(folder, entry), listing))
          : [entry],
      );
    }
  }
  return lists.flat();
}

async function runGit(
  folder: string,
  { env, timeLeft }: Listing,
): Promise<RunResult> {
  const args = [
    "-c",
    "core.fsmonitor=false",
    "-c",
    "protocol.allow=never",
    "ls-files",
    "--cached",
    "--others",
    "--exclude-standard",
    "-z",
  ];
  // The list's own limit ends first, whose message says more, even if it is
  // granted another step and Git's isn't.
  const timeoutMs = timeLeft() + 2 * STEP_MS;
  try {
    return await run("git", args, { cwd: folder, timeoutMs, env });
  } catch (error) {
    timeLeft();
    throw error;
  }
}

/**
 * Tells whether an entry is reached through real folders only, or ones that are
 * gone. A tracked folder can have become a symbolic link since, and an index
 * edited by hand can name anything.
 */
function withinFolder(folder: string): (entry: string) => Promise<boolean> {
  const known = new Map([[".", Promise.resolve(true)]]);
  const isRealFolder = (path: string): Promise<boolean> => {
    const found = known.get(path) ?? lookAt(path);
    known.set(path, found);
    return found;
  };
  const lookAt = async (path: string) => {
    if (!(await isRealFolder(dirname(path)))) return false;
    const found = await look(join(folder, path));
    return found === undefined || found.isDirectory();
  };
  return async (entry) => {
    const parts = entry.toLowerCase().split("/");
    if (parts.some((part) => REFUSED_PARTS.includes(part))) return false;
    return isRealFolder(dirname(entry));
  };
}

async function gitEnvironment(): Promise<NodeJS.ProcessEnv> {
  const own = Object.entries(process.env).filter(
    ([name]) => !name.startsWith("GIT_"),
  );
  return {
    ...Object.fromEntries(own),
    ...(await userEnvironment()),
    LC_ALL: "C",
    GIT_NO_LAZY_FETCH: "1",
  };
}

async function walk(folder: string, listing: Listing): Promise<string[]> {
  listing.timeLeft();
  const entries = await readdir(onDisk(folder), {
    withFileTypes: true,
    encoding: "buffer",
  }).catch((error: unknown) => {
    if (isMissing(error)) return [];
    throw unreadable(folder, error);
  });
  const files = await Promise.all(
    entries.map(async (entry) => {
      const name = nameFrom(entry.name);
      if (HIDDEN_FOLDERS.includes(name)) return [];
      if (!entry.isDirectory()) return [name];
      if (GENERATED_FOLDERS.includes(name)) return [];
      return below(name, await walk(join(folder, name), listing));
    }),
  );
  return files.flat();
}

function below(folder: string, files: string[]): string[] {
  return files.map((file) => join(folder, file));
}

async function look(path: string): Promise<Stats | undefined> {
  try {
    return await lstat(onDisk(path));
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw unreadable(path, error);
  }
}

function unreadable(path: string, error: unknown): Failure {
  return new Failure({
    category: "unavailable",
    message: `${shownName(path)} can't be read: ${error}. Make it readable for you, then list the files again.`,
  });
}
