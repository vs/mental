import { realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import type { HostError, Repository } from "../host/contract.ts";
import { asFailure, errorCode, Failure, isMissing } from "./failure.ts";
import { answerWithin } from "./limit.ts";

type AddedFolder = Pick<Repository, "id" | "path" | "trusted">;

/**
 * Asks the disk about added folders, each folder one question at a time. One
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

  describe({ id, path, trusted }: AddedFolder): Promise<Repository> {
    return this.#ask(path, async () => {
      const present = await holdsTrue(path, () => isAtItsCanonicalPath(path));
      return {
        id,
        name: basename(path),
        path,
        shownPath: await shownPathOf(path),
        languages: present ? await languagesOf(path) : [],
        state: present ? "present" : "missing",
        trusted,
      };
    });
  }

  /** Says why a folder can't be described. A silent one counts as missing. */
  async describeAnyway(
    folder: AddedFolder,
  ): Promise<{ repository: Repository; problems: HostError[] }> {
    try {
      return { repository: await this.describe(folder), problems: [] };
    } catch (error) {
      const { category, message } = asFailure(error);
      const name = basename(folder.path);
      const state = this.#silences.has(folder.path) ? "missing" : "present";
      const shownPath = await shownPathOf(folder.path);
      return {
        repository: { ...folder, name, shownPath, languages: [], state },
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

async function shownPathOf(path: string): Promise<string> {
  const named = homedir();
  if (!isAbsolute(named)) return path;
  const home = await realpath(named).catch(() => named);
  if (path === home) return "~";
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

async function canonicalFolder(folder: string): Promise<string> {
  const path = await realpath(folder).catch((error: unknown) => {
    if (!leadsNowhere(error)) throw unreadable(folder, error);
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

async function isAtItsCanonicalPath(folder: string): Promise<boolean> {
  return (
    (await realpath(folder)) === folder && (await stat(folder)).isDirectory()
  );
}

async function languagesOf(folder: string): Promise<Repository["languages"]> {
  const hasFile = (name: string) =>
    holdsTrue(folder, async () => (await stat(join(folder, name))).isFile());
  const languages: Repository["languages"] = [];
  if (await hasFile("pyproject.toml")) languages.push("python");
  if (await hasFile("Cargo.toml")) languages.push("rust");
  return languages;
}

/** Whether something is there and is as asked, unless the disk can't tell. */
function holdsTrue(
  folder: string,
  question: () => Promise<boolean>,
): Promise<boolean> {
  return question().catch((error: unknown) => {
    if (leadsNowhere(error)) return false;
    throw unreadable(folder, error);
  });
}

/** Symbolic links that lead round in a circle lead nowhere either. */
function leadsNowhere(error: unknown): boolean {
  return isMissing(error) || errorCode(error) === "ELOOP";
}

function unreadable(folder: string, error: unknown): Failure {
  return new Failure({
    category: "unavailable",
    message: `The folder ${folder} can't be read: ${error}. Make it and every folder around it one you can open, then try again.`,
  });
}
