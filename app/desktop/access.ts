import { lstat, realpath } from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import { nameFrom, shownName } from "../host/raw-name.ts";
import { onDisk } from "./disk-names.ts";
import { Failure, isMissing } from "./failure.ts";

/** The folders and files the page may read, and nothing outside them. */
export class Access {
  readonly #roots = new Set<string>();

  /**
   * `root` is a canonical path: a symbolic link put in its place later doesn't
   * pass.
   */
  allow(root: string): void {
    this.#roots.add(root);
  }

  /**
   * Gives the canonical path, also of a file that's missing. A `..` takes back
   * the part before it, even a symbolic link, and one that leads nowhere is
   * refused.
   */
  async check(path: string): Promise<string> {
    if (isAbsolute(path)) {
      const canonical = await canonicalPath(resolve(path));
      for (const root of this.#roots) {
        if (isInside(root, canonical)) return canonical;
      }
    }
    throw new Failure({
      category: "validation",
      message: `${shownName(path)} is outside the workspace's repositories and their libraries, so the app doesn't open it. Add the repository that holds it.`,
    });
  }
}

async function canonicalPath(path: string): Promise<string> {
  try {
    return nameFrom(await realpath(onDisk(path), "buffer"));
  } catch (error) {
    if (!isMissing(error)) throw unopened(path, error);
  }
  if (await isSymbolicLink(path)) {
    throw new Failure({
      category: "not-found",
      message: `${shownName(path)} is a symbolic link to something that doesn't exist, so there is nothing to open. Put back what it leads to, or correct the symbolic link.`,
    });
  }
  return join(await canonicalPath(dirname(path)), basename(path));
}

async function isSymbolicLink(path: string): Promise<boolean> {
  try {
    return (await lstat(onDisk(path))).isSymbolicLink();
  } catch (error) {
    if (isMissing(error)) return false;
    throw unopened(path, error);
  }
}

function unopened(path: string, error: unknown): Failure {
  return new Failure({
    category: "unavailable",
    message: `${shownName(path)} can't be opened: ${error}. Make every folder and symbolic link on its way one you can open, then try again.`,
  });
}

export function isInside(root: string, path: string): boolean {
  const [first] = relative(root, path).split("/");
  return first !== "..";
}

/** The candidate whose folder has the path and is inside the others that do. */
export function innermost<Candidate>(
  path: string,
  candidates: Candidate[],
  folderOf: (candidate: Candidate) => string,
): Candidate | undefined {
  return candidates
    .filter((each) => isInside(folderOf(each), path))
    .sort((one, other) => folderOf(other).length - folderOf(one).length)[0];
}
