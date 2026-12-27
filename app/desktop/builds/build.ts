import type { Build, BuildEnd, Repository } from "../../host/contract.ts";
import { asFailure, Failure } from "../failure.ts";
import { answerWithin, unlessAborted } from "../limit.ts";
import { appFix, type RunResult, run } from "../programs.ts";
import { clipped, problemsOf } from "./diagnostics.ts";
import { inputsOf } from "./inputs.ts";
import { modelFiles } from "./model-files.ts";
import type { BuildRecord, BuildRecords } from "./record.ts";

const LIMITS = {
  /** Measured builds took minutes, and a large repository's can take an hour. */
  timeoutMs: 6 * 3_600_000,
  largestBytes: 20_000_000,
  /** From a cancel to the end of the build. */
  cancelMs: 5_000,
};

interface Started {
  /** The ID of the repository it was started for. */
  repository: string;
  build: Build;
  canceling: AbortController;
  /** Settles once nothing of it runs and its record is written. */
  over: Promise<void>;
}

interface Ended {
  end: BuildEnd;
  /** Without a run the model is the one that was there before. */
  hasRun: boolean;
}

/** The newest build of each folder, and `tell` hears when one starts or ends. */
export class Builds {
  readonly #mentalc: string;
  readonly #records: BuildRecords;
  readonly #tell: (build: Build) => void;
  readonly #limits: typeof LIMITS;
  /** By folder: two repositories of one folder would write the same files. */
  readonly #newest = new Map<string, Started>();

  constructor(
    mentalc: string,
    records: BuildRecords,
    tell: (build: Build) => void,
    limits: Partial<typeof LIMITS> = {},
  ) {
    this.#mentalc = mentalc;
    this.#records = records;
    this.#tell = tell;
    this.#limits = { ...LIMITS, ...limits };
  }

  list(): Build[] {
    return [...this.#newest.values()].map(({ build }) => build);
  }

  isBuilding(path: string): boolean {
    return this.#newest.get(path)?.build.end === null;
  }

  /** `programs` is the PATH on which `mentalc` finds `claude`. */
  start({ id, path }: Pick<Repository, "id" | "path">, programs: string): void {
    if (this.isBuilding(path)) {
      throw new Failure({
        category: "validation",
        message: `A model is being built in ${path} already. Wait until that build has ended, or cancel it, then build again.`,
      });
    }
    const before = Promise.allSettled([
      this.#newest.get(path)?.over,
      this.#records.arrived(path),
    ]);
    const started: Started = {
      repository: id,
      build: { path, startedAt: Date.now(), end: null },
      canceling: new AbortController(),
      over: Promise.resolve(),
    };
    this.#set(started);
    started.over = this.#runToEnd(started, programs, before);
  }

  /**
   * Ends the build that runs in a folder, and what it started. One that ended by
   * itself in the same moment keeps what it found.
   */
  async cancel({ path }: Pick<Repository, "path">): Promise<void> {
    const started = this.#newest.get(path);
    if (started?.build.end !== null) return;
    started.canceling.abort();
    await this.#isOver(started);
  }

  /** Cancels every build that runs. */
  async stopAll(): Promise<void> {
    const all = [...this.#newest.values()];
    for (const { canceling } of all) canceling.abort();
    await Promise.allSettled(all.map((started) => this.#isOver(started)));
  }

  /**
   * For a repository that was removed or located at `folder`. The located one
   * still says why its build was ended, unless a build runs there.
   */
  forget(repository: string, folder?: string): void {
    const message =
      "The app ended the build, since its repository was removed from the workspace or located somewhere else. Build the model again.";
    const end: BuildEnd = { kind: "failed", message, command: null };
    for (const started of [...this.#newest.values()]) {
      const { build } = started;
      if (started.repository !== repository || build.end !== null) continue;
      started.canceling.abort();
      this.#end(started, end);
      if (folder === undefined || folder === build.path) continue;
      if (this.isBuilding(folder)) continue;
      this.#set({ ...started, build: { ...build, path: folder, end } });
    }
  }

  /** Takes the record of a located repository's build along to its new folder. */
  async carryRecord(repository: string, from: string, to: string) {
    if (from === to) return;
    const newest = this.#newest.get(from);
    const ending =
      newest?.repository === repository ? [this.#isOver(newest)] : [];
    await this.#records.carry(from, to, Promise.allSettled(ending));
  }

  async #isOver({ build: { path }, over }: Started): Promise<void> {
    const isSlow = (limit: string) =>
      `The build in ${path} didn't end within ${limit} after it was canceled. The disk it uses may not answer: connect it again or eject it, or restart the app.`;
    await answerWithin(this.#limits.cancelMs, isSlow, () => over);
  }

  #set(started: Started): void {
    this.#newest.set(started.build.path, started);
    this.#tell(started.build);
  }

  /** The first end counts: what `forget` ends still runs for a moment. */
  #end(started: Started, end: BuildEnd): void {
    if (started.build.end !== null) return;
    started.build = { ...started.build, end };
    this.#tell(started.build);
  }

  async #runToEnd(
    started: Started,
    programs: string,
    before: Promise<unknown>,
  ): Promise<void> {
    await before;
    const { signal } = started.canceling;
    try {
      this.#end(started, await this.#recorded(started, programs, signal));
    } catch (error) {
      this.#end(started, canceledBy(error, signal) ?? unrecorded(error));
    }
  }

  /** Recorded as running first, so that a crash of the app leaves a mark. */
  async #recorded(
    { repository, build: { path, startedAt } }: Started,
    programs: string,
    signal: AbortSignal,
  ): Promise<BuildEnd> {
    const earlier = await this.#records.stored(path);
    const { inputs } = await unlessAborted(signal, () =>
      inputsOf(path, signal),
    );
    const running: BuildRecord = {
      format: 1,
      startedAt,
      endedAt: null,
      outcome: "running",
      inputs,
    };
    await this.#records.write(path, running);
    const work = { path, repository, programs, signal };
    const { end, hasRun } = await this.#endOf(work);
    const record = { ...running, endedAt: Date.now(), outcome: end.kind };
    try {
      await this.#records.write(path, hasRun ? record : earlier);
    } catch (error) {
      // Without this record the model may be incomplete, as after these.
      if (end.kind === "finished") throw error;
    }
    return end;
  }

  async #endOf(work: {
    path: string;
    repository: string;
    programs: string;
    signal: AbortSignal;
  }): Promise<Ended> {
    const { path, repository, programs, signal } = work;
    if (signal.aborted) return { end: { kind: "canceled" }, hasRun: false };
    const { timeoutMs, largestBytes } = this.#limits;
    try {
      const result = await run(this.#mentalc, ["build", "--json"], {
        cwd: path,
        env: { ...process.env, PATH: programs },
        repository,
        timeoutMs,
        largestBytes,
        signal,
      });
      return { end: await endFrom(result, path), hasRun: true };
    } catch (error) {
      const end = this.#endBy(error, path, signal);
      return { end, hasRun: hasStarted(error) };
    }
  }

  #endBy(error: unknown, path: string, signal: AbortSignal): BuildEnd {
    const canceled = canceledBy(error, signal);
    if (canceled) return canceled;
    const { message, category, cause } = asFailure(error);
    if (cause !== undefined) return cantStart(this.#mentalc, cause);
    const inTerminal = `cd ${quoted(path)} && ${quoted(this.#mentalc)} build`;
    const command = category === "not-found" ? null : inTerminal;
    return { kind: "failed", message, command };
  }
}

function canceledBy(
  error: unknown,
  { aborted, reason }: AbortSignal,
): BuildEnd | undefined {
  return aborted && error === reason ? { kind: "canceled" } : undefined;
}

function unrecorded(error: unknown): BuildEnd {
  const { message } = asFailure(error);
  return { kind: "failed", message, command: null };
}

/** Whether a program that failed ran at all, rather than wasn't there. */
function hasStarted(error: unknown): boolean {
  if (!(error instanceof Failure)) return true;
  return error.cause === undefined && error.category !== "not-found";
}

function cantStart(mentalc: string, cause: unknown): BuildEnd {
  return {
    kind: "failed",
    message: `${mentalc}, which builds a model, can't be started: ${cause}. ${appFix("run the command below in the app's own repository")} Then build the model again.`,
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
  const hasModel = (await modelFiles(folder)).builtAt !== null;
  return { kind: "finished", code, problems, hasModel, whyUnplaced };
}

function unclear(what: string): Failure {
  return new Failure({
    category: "unavailable",
    message: `mentalc ${what}. Run it in a terminal to see more.`,
  });
}

/** As one word of a shell's command. */
function quoted(path: string): string {
  return `'${path.replaceAll("'", "'\\''")}'`;
}
