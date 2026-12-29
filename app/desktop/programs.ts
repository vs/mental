import assert from "node:assert/strict";
import {
  type ChildProcess,
  type ChildProcessWithoutNullStreams,
  spawn,
} from "node:child_process";
import { once } from "node:events";
import { access, constants } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { Readable } from "node:stream";
import { nameFrom } from "../host/raw-name.ts";
import { errorCode, Failure, isMissing } from "./failure.ts";
import { type Limit, startLimit } from "./limit.ts";

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

interface RunOptions {
  cwd: string;
  /** `null` lets it run until it ends or `signal` ends it. */
  timeoutMs: number | null;
  /** The most it may write to stdout and stderr together. */
  largestBytes?: number;
  /** All of the program's environment; the app's own when it's left out. */
  env?: NodeJS.ProcessEnv;
  /** The ID of the repository it runs for, and ends with. */
  repository?: string;
  /**
   * Ends it, and makes `run` throw the signal's reason, unless the program has
   * ended by itself just before.
   */
  signal?: AbortSignal;
}

/** How long a process that left the group may hold a canceled program's output. */
const OUTPUT_LIMIT_MS = 1_000;

/** Each program that runs leads a process group, which has its ID. */
const groups = new Map<number, string | undefined>();

/**
 * Runs a program to its end. Every process it started ends with it, except one
 * that left its process group.
 */
export async function run(
  program: string,
  args: string[],
  {
    timeoutMs,
    largestBytes = Number.POSITIVE_INFINITY,
    signal: canceling,
    ...options
  }: RunOptions,
): Promise<RunResult> {
  const { child, pid } = await start(program, options, () =>
    spawn(program, args, {
      ...options,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    }),
  );
  const closeOutput = () => {
    child.stdout.destroy();
    child.stderr.destroy();
  };
  let excess: string | undefined;
  const endFor = (reason: string) => {
    excess = reason;
    endGroup(pid);
    closeOutput();
  };
  let bytes = 0;
  const count = (chunk: Buffer) => {
    bytes += chunk.length;
    if (bytes > largestBytes) {
      endFor(`wrote more than ${largestBytes / 1_000_000} MB`);
    }
  };
  const stdout = collect(child.stdout, count);
  const stderr = collect(child.stderr, count);
  const limit =
    timeoutMs === null
      ? undefined
      : startLimit(timeoutMs, () =>
          endFor(`didn't finish within ${timeoutMs / 1000} s`),
        );
  const cancel = whenAborted(canceling, () => endGroup(pid), closeOutput);
  const [code, signal] = await once(child, "close");
  limit?.stop();
  cancel.stop();
  if (excess !== undefined) {
    throw new Failure({
      category: "unavailable",
      message: `${program} ${excess} in ${options.cwd}, so the app ended it. Try again; if it happens again, run it there in a terminal to see why.`,
    });
  }
  if (code === null || cancel.isCutOff()) canceling?.throwIfAborted();
  if (code === null) {
    throw new Failure({
      category: "unavailable",
      message: `${program} was ended by ${signal} in ${options.cwd}. Try again; if it ends again, run it there in a terminal to see why.`,
    });
  }
  return { code, stdout: nameFrom(stdout()), stderr: stderr().toString() };
}

/** Ends a program at the signal, and its output if that stays open. */
function whenAborted(
  signal: AbortSignal | undefined,
  end: () => void,
  closeOutput: () => void,
) {
  let isCutOff = false;
  let limit: Limit | undefined;
  const cancel = () => {
    end();
    limit = startLimit(OUTPUT_LIMIT_MS, () => {
      isCutOff = true;
      closeOutput();
    });
  };
  if (signal?.aborted) cancel();
  signal?.addEventListener("abort", cancel);
  const stop = () => {
    signal?.removeEventListener("abort", cancel);
    limit?.stop();
  };
  return { isCutOff: () => isCutOff, stop };
}

export interface LastingProgram {
  child: ChildProcessWithoutNullStreams;
  /** Settles when it and what it started have ended. */
  ended: Promise<[code: number | null, signal: NodeJS.Signals | null]>;
  end(): void;
}

/** Starts a program that runs until it is ended, and that is talked with. */
export async function startLasting(
  program: string,
  args: string[],
  options: Pick<RunOptions, "cwd" | "env" | "repository">,
): Promise<LastingProgram> {
  const { child, pid } = await start(program, options, () =>
    spawn(program, args, { ...options, detached: true, stdio: "pipe" }),
  );
  return {
    child,
    ended: once(child, "close") as LastingProgram["ended"],
    end: () => endGroup(pid),
  };
}

/** Whether a program runs that `endPrograms` would end. */
export function hasPrograms(): boolean {
  return groups.size > 0;
}

/** Ends every program that still runs, with the processes it started. */
export function endPrograms(): void {
  for (const pid of groups.keys()) endGroup(pid);
}

/** Ends those that run for a repository, as `endPrograms` does. */
export function endProgramsOf(repository: string): void {
  for (const [pid, runsFor] of groups) {
    if (runsFor === repository) endGroup(pid);
  }
}

async function start<C extends ChildProcess>(
  program: string,
  options: Pick<RunOptions, "cwd" | "repository">,
  begin: () => C,
): Promise<{ child: C; pid: number }> {
  try {
    const child = begin();
    const { pid } = child;
    if (pid !== undefined) {
      // At once: what ends programs can come before the "spawn" event.
      groups.set(pid, options.repository);
      child.once("exit", () => endGroup(pid));
    }
    await once(child, "spawn");
    assert(pid !== undefined, "A program that started has an ID.");
    return { child, pid };
  } catch (error) {
    await requireFolder(options.cwd, program);
    const failure = new Failure({
      category: "unavailable",
      message: `${program} can't be started: ${error}. ${isAbsolute(program) ? APP_FIX : PATH_FIX}`,
    });
    throw Object.assign(failure, { cause: error });
  }
}

/**
 * For the app's own programs, which are named by their whole path. So are the
 * login shell and a picked rust-analyzer, whose callers word their own failures.
 */
const APP_FIX = appFix("run pnpm install in its app folder");
const PATH_FIX =
  "Install it, or correct the PATH your login shell sets, then restart the app.";

/** What brings back a program of the app's own, in the package or its source. */
export function appFix(inSource: string): string {
  return `Install the app again, or ${inSource} if you run it from its source.`;
}

async function requireFolder(path: string, program: string): Promise<void> {
  try {
    await access(`${path}/.`, constants.X_OK);
  } catch (error) {
    const failed = `${program} can't be started in ${path}`;
    throw new Failure(
      isMissing(error)
        ? {
            category: "not-found",
            message: `${failed}, which isn't a folder: ${error}. Put the folder back, or locate the repository again.`,
          }
        : {
            category: "unavailable",
            message: `${failed}: ${error}. Make it and every folder around it one you can open, then try again.`,
          },
    );
  }
}

function collect(
  stream: Readable,
  count: (chunk: Buffer) => void,
): () => Buffer {
  const chunks: Buffer[] = [];
  stream.on("data", (chunk: Buffer) => {
    chunks.push(chunk);
    count(chunk);
  });
  return () => Buffer.concat(chunks);
}

function endGroup(pid: number): void {
  if (!groups.delete(pid)) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch (error) {
    // macOS answers EPERM for a group in which every process has ended.
    assert(["ESRCH", "EPERM"].includes(String(errorCode(error))));
  }
}

/** Any shell reads this alike: two programs by path, and one quoted word. */
const PRINT_ENVIRONMENT = "/usr/bin/printf '\\0'; /usr/bin/env -0";

let asked: Promise<string> | undefined;

/**
 * The folders of the user's programs, which an app started from the Dock isn't
 * given. The login shell is asked once per run of the app.
 */
export function userPath(): Promise<string> {
  asked ??= askShellForPath();
  return asked;
}

/** For a program that runs in a repository: `PATH`, and nothing is installed. */
export async function userEnvironment() {
  return {
    PATH: await userPath(),
    // mise, if it stands in for the program, would install what the repository
    // names.
    MISE_AUTO_INSTALL: "0",
    // A tool that the repository marks as `lazy` is installed all the same
    // outside mise's safe mode.
    MISE_SAFE: "1",
  };
}

export async function askShellForPath(timeoutMs = 5_000): Promise<string> {
  const home = homedir();
  const found = await pathFromShell(home, timeoutMs);
  if (found !== undefined) return absoluteFolders(found);
  const usual = [
    process.env.PATH,
    "/opt/homebrew/bin",
    "/usr/local/bin",
    join(home, ".local/bin"),
    join(home, ".cargo/bin"),
  ];
  return absoluteFolders(usual.join(":"));
}

async function pathFromShell(
  home: string,
  timeoutMs: number,
): Promise<string | undefined> {
  const shell = process.env.SHELL || "/bin/zsh";
  try {
    const { code, stdout } = await run(
      shell,
      ["-l", "-i", "-c", PRINT_ENVIRONMENT],
      { cwd: home, timeoutMs },
    );
    if (code !== 0) return undefined;
    return stdout
      .split("\0")
      .slice(1)
      .find((variable) => variable.startsWith("PATH="))
      ?.slice("PATH=".length);
  } catch (error) {
    assert(error instanceof Failure);
    return undefined;
  }
}

/** A relative folder would find a repository's own programs, and run them. */
function absoluteFolders(path: string): string {
  return path.split(":").filter(isAbsolute).join(":");
}
