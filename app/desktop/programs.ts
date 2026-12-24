import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { Readable } from "node:stream";
import { errorCode, Failure } from "./failure.ts";

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

interface RunOptions {
  cwd: string;
  timeoutMs: number;
  /** All of the program's environment; the app's own when it's left out. */
  env?: NodeJS.ProcessEnv;
}

/** Each program that runs leads a process group, which has its ID. */
const groups = new Set<number>();

/**
 * Runs a program to its end. Every process it started ends with it, except one
 * that left its process group.
 */
export async function run(
  program: string,
  args: string[],
  { timeoutMs, ...options }: RunOptions,
): Promise<RunResult> {
  const { child, pid } = await start(program, args, options);
  groups.add(pid);
  child.once("exit", () => endGroup(pid));
  const stdout = collect(child.stdout);
  const stderr = collect(child.stderr);
  let late = false;
  const limit = setTimeout(() => {
    late = true;
    endGroup(pid);
    child.stdout.destroy();
    child.stderr.destroy();
  }, timeoutMs);
  const [code, signal] = await once(child, "close");
  clearTimeout(limit);
  if (late) {
    throw new Failure({
      category: "unavailable",
      message: `${program} didn't finish in ${options.cwd} within ${timeoutMs / 1000} s, so the app ended it. Try again; if it hangs again, run it there in a terminal to see why.`,
    });
  }
  if (code === null) {
    throw new Failure({
      category: "unavailable",
      message: `${program} was ended by ${signal} in ${options.cwd}. Try again; if it ends again, run it there in a terminal to see why.`,
    });
  }
  return { code, stdout: stdout(), stderr: stderr() };
}

/** Ends every program that still runs, with the processes it started. */
export function endPrograms(): void {
  for (const pid of groups) endGroup(pid);
}

async function start(
  program: string,
  args: string[],
  options: Omit<RunOptions, "timeoutMs">,
) {
  try {
    const child = spawn(program, args, {
      ...options,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    await once(child, "spawn");
    const { pid } = child;
    assert(pid !== undefined, "A program that started has an ID.");
    return { child, pid };
  } catch (error) {
    if (await isFolder(options.cwd)) {
      throw new Failure({
        category: "unavailable",
        message: `${program} can't be started: ${error}. Install it, or correct the PATH your login shell sets, then restart the app.`,
      });
    }
    throw new Failure({
      category: "not-found",
      message: `${program} can't be started in ${options.cwd}, which isn't a folder: ${error}. Put the folder back, or locate the repository again.`,
    });
  }
}

function isFolder(path: string): Promise<boolean> {
  return stat(path).then(
    (found) => found.isDirectory(),
    () => false,
  );
}

function collect(stream: Readable): () => string {
  const chunks: Buffer[] = [];
  stream.on("data", (chunk: Buffer) => chunks.push(chunk));
  return () => Buffer.concat(chunks).toString();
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
