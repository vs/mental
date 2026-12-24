import { realpath, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import type { HostError, Repository } from "../host/contract.ts";
import { asFailure, Failure } from "./failure.ts";
import { answerWithin } from "./limit.ts";

type LinkedFolder = Pick<Repository, "id" | "path" | "trusted">;

/**
 * Asks the disk about linked folders, each folder one question at a time. One
 * that didn't answer in time isn't asked again until it does: an open question
 * holds one of Node's four threads for all disks.
 */
export class Folders {
  readonly #limitMs: number;
  readonly #lastAnswers = new Map<string, Promise<unknown>>();
  readonly #silences = new Map<string, HostError>();

  constructor(limitMs: number) {
    this.#limitMs = limitMs;
  }

  describe({ id, path, trusted }: LinkedFolder): Promise<Repository> {
    return this.#ask(path, async () => {
      const present = await isFolderAtItsCanonicalPath(path);
      return {
        id,
        name: basename(path),
        path,
        languages: present ? await languagesOf(path) : [],
        state: present ? "present" : "missing",
        trusted,
      };
    });
  }

  /** Describes a folder that doesn't answer as missing, and says why. */
  async describeAnyway(
    folder: LinkedFolder,
  ): Promise<{ repository: Repository; problems: HostError[] }> {
    try {
      return { repository: await this.describe(folder), problems: [] };
    } catch (error) {
      const { category, message } = asFailure(error);
      const name = basename(folder.path);
      return {
        repository: { ...folder, name, languages: [], state: "missing" },
        problems: [{ category, message }],
      };
    }
  }

  canonical(folder: string): Promise<string> {
    return this.#ask(folder, () => canonicalFolder(folder));
  }

  #ask<T>(folder: string, question: () => Promise<T>): Promise<T> {
    const silence = this.#silences.get(folder);
    if (silence !== undefined) return Promise.reject(new Failure(silence));
    const answer = (this.#lastAnswers.get(folder) ?? Promise.resolve()).then(
      question,
    );
    this.#lastAnswers.set(
      folder,
      Promise.allSettled([answer]).then(() => this.#silences.delete(folder)),
    );
    const isSilent = (limit: string) => {
      const message = `The folder ${folder} didn't answer within ${limit}. Connect its network volume or disk again, or eject it, then try again.`;
      this.#silences.set(folder, { category: "unavailable", message });
      return message;
    };
    return answerWithin(this.#limitMs, isSilent, () => answer);
  }
}

async function canonicalFolder(folder: string): Promise<string> {
  const path = await realpath(folder).catch((error: unknown) => {
    throw new Failure({
      category: "not-found",
      message: `The folder ${folder} can't be opened: ${error}. Pick a folder that exists.`,
    });
  });
  if (!(await stat(path)).isDirectory()) {
    throw new Failure({
      category: "validation",
      message: `${folder} isn't a folder. Pick the repository's own folder.`,
    });
  }
  return path;
}

async function isFolderAtItsCanonicalPath(path: string): Promise<boolean> {
  try {
    return (await realpath(path)) === path && (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function languagesOf(path: string): Promise<Repository["languages"]> {
  const languages: Repository["languages"] = [];
  if (await isFile(join(path, "pyproject.toml"))) languages.push("python");
  if (await isFile(join(path, "Cargo.toml"))) languages.push("rust");
  return languages;
}

function isFile(path: string): Promise<boolean> {
  return stat(path).then(
    (found) => found.isFile(),
    () => false,
  );
}
