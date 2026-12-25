import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Build, BuildEnd, Repository } from "../../host/contract.ts";
import { asFailure, Failure, isMissing } from "../failure.ts";
import { type RunResult, run } from "../programs.ts";
import { clipped, problemsOf } from "./diagnostics.ts";

/** Measured builds took minutes, and a large repository's can take an hour. */
const LIMITS = { timeoutMs: 6 * 3_600_000, largestBytes: 20_000_000 };

interface Started {
  /** The ID of the repository it was started for. */
  repository: string;
  build: Build;
}

/** The newest build of each folder, and `tell` hears when one starts or ends. */
export class Builds {
  readonly #mentalc: string;
  readonly #tell: (build: Build) => void;
  readonly #limits: typeof LIMITS;
  /** By folder: two repositories of one folder would write the same files. */
  readonly #newest = new Map<string, Started>();

  constructor(mentalc: string, tell: (build: Build) => void, limits = LIMITS) {
    this.#mentalc = mentalc;
    this.#tell = tell;
    this.#limits = limits;
  }

  list(): Build[] {
    return [...this.#newest.values()].map(({ build }) => build);
  }

  /** `programs` is the PATH on which `mentalc` finds `claude`. */
  start({ id, path }: Pick<Repository, "id" | "path">, programs: string): void {
    if (this.#newest.get(path)?.build.end === null) {
      throw new Failure({
        category: "validation",
        message: `A model is being built in ${path} already. Wait until that build has ended, then build again.`,
      });
    }
    const started: Started = {
      repository: id,
      build: { path, startedAt: Date.now(), end: null },
    };
    this.#set(started);
    void this.#endOf(started, programs).then((end) => this.#end(started, end));
  }

  /**
   * For a repository whose programs were ended, as it was unlinked or located
   * at `folder`. The located one still says why, unless a build runs there.
   */
  forget(repository: string, folder?: string): void {
    const message =
      "The app ended the build, since its repository was unlinked or located somewhere else. Build the model again.";
    const end: BuildEnd = { kind: "failed", message, command: null };
    for (const started of [...this.#newest.values()]) {
      const { build } = started;
      if (started.repository !== repository || build.end !== null) continue;
      this.#end(started, end);
      if (folder === undefined || folder === build.path) continue;
      if (this.#newest.get(folder)?.build.end === null) continue;
      this.#set({ repository, build: { ...build, path: folder, end } });
    }
  }

  #set(started: Started): void {
    this.#newest.set(started.build.path, started);
    this.#tell(started.build);
  }

  #end(started: Started, end: BuildEnd): void {
    const { repository, build } = started;
    if (this.#newest.get(build.path) !== started) return;
    this.#set({ repository, build: { ...build, end } });
  }

  async #endOf(
    { repository, build: { path } }: Started,
    programs: string,
  ): Promise<BuildEnd> {
    try {
      const result = await run(this.#mentalc, ["build", "--json"], {
        cwd: path,
        env: { ...process.env, PATH: programs },
        repository,
        ...this.#limits,
      });
      return await endFrom(result, path);
    } catch (error) {
      const { message, category, cause } = asFailure(error);
      if (cause !== undefined) return cantStart(this.#mentalc, cause);
      const inTerminal = `cd ${quoted(path)} && ${quoted(this.#mentalc)} build`;
      const command = category === "not-found" ? null : inTerminal;
      return { kind: "failed", message, command };
    }
  }
}

function cantStart(mentalc: string, cause: unknown): BuildEnd {
  return {
    kind: "failed",
    message: `${mentalc}, which builds a model, can't be started: ${cause}. In the folder of Mental's source, run the command below, then build the model again.`,
    command: "cargo build -p mental-mentalc",
  };
}

async function endFrom(
  { code, stdout, stderr }: RunResult,
  folder: string,
): Promise<BuildEnd> {
  if (code !== 0 && code !== 1) {
    const said = stderr.trim().replace(/^error: /, "");
    if (said === "") {
      throw unclear(`ended with exit code ${code} and didn't say why`);
    }
    return { kind: "failed", message: clipped(said), command: null };
  }
  const { problems, whyUnplaced } = await problemsOf(stdout, folder);
  if (code === 1 && problems.length === 0) {
    throw unclear("found errors in the project, but printed none");
  }
  const hasModel = await hasRecords(join(folder, ".mental/model"));
  return { kind: "finished", code, problems, hasModel, whyUnplaced };
}

function unclear(what: string): Failure {
  return new Failure({
    category: "unavailable",
    message: `mentalc ${what}. Run it in a terminal to see more.`,
  });
}

/** A kind of record without one has an empty file. */
async function hasRecords(model: string): Promise<boolean> {
  try {
    const names = await readdir(model);
    const sizes = await Promise.all(
      names
        .filter((name) => name.endsWith(".jsonl"))
        .map(async (name) => (await stat(join(model, name))).size),
    );
    return sizes.some((size) => size > 0);
  } catch (error) {
    if (isMissing(error)) return false;
    throw new Failure({
      category: "unavailable",
      message: `${model} can't be read: ${error}. Make it a folder you can read, then build the model again.`,
    });
  }
}

/** As one word of a shell's command. */
function quoted(path: string): string {
  return `'${path.replaceAll("'", "'\\''")}'`;
}
