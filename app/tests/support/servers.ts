import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { asFailure } from "../../desktop/failure.ts";
import type { Question } from "../../desktop/servers/messages.ts";
import type { ServerPool } from "../../desktop/servers/pool.ts";
import type { WorkspaceRepository } from "../../desktop/trust.ts";
import type { Language, Reply } from "../../host/contract.ts";
import { standIn } from "./stand-in.ts";
import { unchangingRepository } from "./unchanging-repository.ts";

/** What a stand-in server does from one start to its end. */
export interface ServerPlan {
  /** What it writes as it starts. */
  stderr?: string;
  exitsAtStart?: boolean;
  /** The method that makes it exit. */
  exitsOn?: string;
  neverAnswers?: string;
  /** The method it answers after `lateMs` only. */
  answersLate?: string;
  lateMs?: number;
  /** The file it waits for instead of `lateMs`. */
  lateUntil?: string;
  answers?: Record<string, unknown>;
  /** Its answers to a method, one for each time it is asked. */
  answersInTurn?: Record<string, unknown[]>;
  errors?: Record<string, string>;
  /** The method it says a change overtook, and how often before it answers. */
  overtaken?: string;
  times?: number;
  /** The method on which it writes `raw` as it is. */
  writesRawOn?: string;
  raw?: string;
  /** The methods it asks the app once it is initialized. */
  asks?: string[];
  /** Once it is initialized, it reads no more or closes its input. */
  deafens?: "pause" | "close";
  /** What it says of its loading, after `loadsForMs`. */
  statuses?: object[];
  loadsForMs?: number;
}

export interface StandInServer {
  program: string;
  /** The process ID of each start. */
  starts(): Promise<number[]>;
  /** Every message it got, over all its starts. */
  received(): Promise<{ method?: string; params?: object; id?: number }[]>;
}

const lines = async (path: string) => {
  const text = await readFile(path, "utf8").catch(() => "");
  return text.split("\n").filter((line) => line !== "");
};

/** An added repository as the workspaces give it, without them. */
export const repositoryAt = (
  path: string,
  trusted = false,
): WorkspaceRepository =>
  unchangingRepository({
    id: "6f0f2f0e-55a5-4c0e-9a55-0f7e35a1c001",
    name: basename(path),
    path,
    shownPath: path,
    languages: ["python", "rust"],
    state: "present",
    trusted,
  });

/** A server whose nth start follows the nth plan, or the last one there is. */
export async function standInServer(
  folder: string,
  plans: ServerPlan[],
): Promise<StandInServer> {
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "plans.json"), JSON.stringify(plans));
  const script = join(import.meta.dirname, "stand-in-server.ts");
  const program = await standIn(
    join(folder, "server"),
    `[ "$1" = --version ] && echo rust-analyzer 1 && exit\nexec '${process.execPath}' '${script}' '${folder}'`,
  );
  return {
    program,
    starts: async () => (await lines(join(folder, "starts"))).map(Number),
    received: async () =>
      (await lines(join(folder, "received"))).map((line) => JSON.parse(line)),
  };
}

/** Asks one question, and gives what a page would be told. */
export async function answerOf<T>(
  pool: ServerPool,
  repository: WorkspaceRepository,
  language: Language,
  question: Question<T>,
): Promise<Reply<T>> {
  try {
    const value = await pool.converse(repository, language, ({ ask }) =>
      ask(question),
    );
    return { ok: true, value };
  } catch (error) {
    const { category, message } = asFailure(error);
    return { ok: false, error: { category, message } };
  }
}
