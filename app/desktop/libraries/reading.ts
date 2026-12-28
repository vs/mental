import { readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { parse, type TomlError } from "smol-toml";
import { z } from "zod";
import type { Library } from "../../host/contract.ts";
import { asFailure, Failure, isMissing } from "../failure.ts";
import { LARGEST_OPENED_BYTES, readBytes } from "../files/read.ts";

export interface Problem {
  message: string;
  command: string | null;
  cargoMessage?: string | null;
}

/** What one language gives a repository, in any order. */
export interface LanguageLibraries {
  found: Library[];
  problems: Problem[];
}

/** A package that is used from its own folder. */
export interface LocalPackage {
  /** As its language compares names; `null` if it has none. */
  name: string | null;
  path: string;
  /** What it asks for itself. */
  needs: Need[];
}

/** A package that another asks for. */
export interface Need {
  /** As its language compares names. */
  name: string;
  /** Its folder, if it is used from one. */
  path: string | null;
}

/** A package that a repository has installed, or would have. */
interface Use extends Need {
  /** Its folder by the project's files, from which another can be installed. */
  askedPath: string | null;
}

/** A library's file where one repository has it installed. */
export interface InstalledFile {
  /** Absolute. */
  path: string;
  /** The library's. */
  version: string;
}

/** What an installed file is a copy of, as far as the installer says. */
export interface InstalledCopy {
  /** The package's, as in `LocalPackage`. */
  name: string;
  version: string;
  /** The file's path in the folder that the package was installed into. */
  file: string;
  /** The folder it was installed from, as it is written, if it was from one. */
  writtenPath: string | null;
}

export interface PlacedCopy extends Pick<InstalledCopy, "name" | "file"> {
  /** The folder it was installed from, without symbolic links. */
  localPath: string | null;
}

/** What one language gives a repository, itself and its neighbors. */
export interface LanguagePackages {
  packages: LocalPackage[];
  /** All that the repository's own packages need, also through others. */
  uses: Use[];
  problems: Problem[];
}

/** The libraries that can't be listed, so that none holds back another. */
export class Unlisted {
  readonly #failures: [library: string, failure: Failure][] = [];

  /** Gives `undefined` for a library whose work fails. */
  async unlessFailed<T>(
    library: string,
    work: () => Promise<T>,
  ): Promise<T | undefined> {
    try {
      return await work();
    } catch (error) {
      this.#failures.push([library, asFailure(error)]);
      return undefined;
    }
  }

  get names(): string[] {
    return this.#failures.map(([library]) => library);
  }

  get failures(): Failure[] {
    return this.#failures.map(([, failure]) => failure);
  }

  /** One for them all: a folder that holds each can be what fails. */
  problems(): Problem[] {
    const [first, ...more] = this.#failures.toSorted(([one], [other]) =>
      one < other ? -1 : 1,
    );
    if (!first) return [];
    const [library, { message, command }] = first;
    const others = more.length > 0 ? ` (and ${more.length} more)` : "";
    return [
      { message: `${library} isn't listed${others}: ${message}`, command },
    ];
  }
}

/** TOML takes the parser several times as long as a list of files. */
const LARGEST_TOML_BYTES = 10_000_000;
const MOST_BYTES_IN_ALL = 200_000_000;

/** Tens of times what the largest libraries in use have. */
const MOST_LISTED = 100_000;

/** The longest path that macOS opens. */
export const LONGEST_PATH = 1_024;

/**
 * Reads the files of one request, up to a limit in all: what is in one is read
 * on the main process, which does nothing else until the next.
 */
export class Reader {
  #left = MOST_BYTES_IN_ALL;

  /** Gives `undefined` for a missing file. Bytes that aren't UTF-8 become U+FFFD. */
  async text(
    path: string,
    largest = LARGEST_OPENED_BYTES,
  ): Promise<string | undefined> {
    const read = await readBytes(path, Math.min(this.#left, largest));
    if (read.kind === "deleted") return undefined;
    if (read.kind !== "bytes") {
      throw new Failure({
        category: "unavailable",
        message:
          read.kind === "not-a-file"
            ? `${path} isn't a file. Put a file in its place, or remove it.`
            : tooLarge(path, read.bytes, largest),
      });
    }
    this.#left -= read.bytes.length;
    return new TextDecoder().decode(read.bytes);
  }

  async toml<T>(path: string, schema: z.ZodType<T>): Promise<T | undefined> {
    const text = await this.text(path, LARGEST_TOML_BYTES);
    if (text === undefined) return undefined;
    const read = tomlText.pipe(schema).safeParse(text);
    if (read.success) return read.data;
    const issue = read.error.issues[0] as z.core.$ZodIssue;
    const place = issue.path.slice(0, 1).map((name) => `${String(name)}: `);
    throw new Failure({
      category: "unavailable",
      message: `${path} can't be read: ${place}${issue.message}. Correct the file.`,
    });
  }
}

function tooLarge(path: string, bytes: number, largest: number): string {
  return bytes > largest
    ? `${path} has ${bytes} bytes, more than the ${inMegabytes(largest)} the app reads. Make it smaller, or put back the file its tool writes.`
    : `The files that describe the libraries are over the ${inMegabytes(MOST_BYTES_IN_ALL)} the app reads in all, at ${path}. Take packages that the project doesn't need out of its environment.`;
}

const inMegabytes = (bytes: number) => `${bytes / 1_000_000} MB`;

/** The parser's own message quotes the file, which can hold a secret. */
const tomlText = z.string().transform((text, context): unknown => {
  try {
    return parse(text);
  } catch (error) {
    context.addIssue(`line ${(error as TomlError).line} isn't valid TOML`);
    return z.NEVER;
  }
});

/** The parser's own message quotes the text. */
export const jsonText = z.string().transform((text, context): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    context.addIssue("Expected JSON");
    return z.NEVER;
  }
});

/**
 * The files of a library as sorted paths relative to its folder, without what
 * has a name in `skipped`. Symbolic links aren't followed, so nothing outside is
 * found.
 */
export async function filesIn(
  library: string,
  skipped: string[],
  signal: AbortSignal,
): Promise<string[]> {
  let listed = 0;
  async function below(folder: string): Promise<string[]> {
    signal.throwIfAborted();
    const read = readdir(join(library, folder), { withFileTypes: true });
    const entries = (await unlessMissing(join(library, folder), read)) ?? [];
    listed += entries.length;
    if (listed > MOST_LISTED) {
      throw new Failure({
        category: "validation",
        message: `${library} has more than ${MOST_LISTED} files and folders, the most the app lists of one library. Take out what doesn't belong there, or open it in another program.`,
      });
    }
    const files = await Promise.all(
      entries.map(async (entry) => {
        const path = join(folder, entry.name);
        if (entry.isFile()) return [path];
        if (!entry.isDirectory() || skipped.includes(entry.name)) return [];
        return below(path);
      }),
    );
    return files.flat();
  }
  return (await below("")).sort();
}

/** The names in a folder, in no order; none if it's missing. */
export async function namesIn(folder: string): Promise<string[]> {
  return (await unlessMissing(folder, readdir(folder))) ?? [];
}

/** The path without symbolic links, or `undefined` if it leads to nothing. */
export function canonicalPath(path: string): Promise<string | undefined> {
  return unlessMissing(path, realpath(path));
}

/** The path without symbolic links. One that leads nowhere stands as it is written. */
export async function standing(path: string): Promise<string> {
  return realpath(path).catch(() => path);
}

export async function unlessMissing<T>(
  path: string,
  work: Promise<T>,
): Promise<T | undefined> {
  try {
    return await work;
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw new Failure({
      category: "unavailable",
      message: `${path} can't be opened: ${error}. Make every folder and symbolic link on its way one you can open, then try again.`,
    });
  }
}
