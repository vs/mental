import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { expect, onTestFinished, vi } from "vitest";
import { SYSTEM_WAIT } from "./limits.ts";

/** Writes a shell script that stands in for a program, and gives its path. */
export async function standIn(path: string, body: string): Promise<string> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return path;
}

/**
 * What a stand-in waits with while a condition of the shell holds. It ends
 * once the folder is gone, as after a failed test, or what started it is.
 */
export const waitWhile = (condition: string, folder: string) =>
  `while [ ${condition} ]; do [ -d '${folder}' ] && kill -0 $PPID || exit; sleep 0.02; done`;

/** Starts a program from another, and gives that and the program's process. */
export async function startedByAnother(
  path: string,
  cwd: string,
): Promise<{ starter: ChildProcess; pid: number }> {
  const script = `'${path}' > /dev/null & echo $!; wait`;
  const starter = spawn("/bin/sh", ["-c", script], {
    cwd,
    stdio: ["ignore", "pipe", "ignore"],
  });
  onTestFinished(() => void starter.kill());
  const [said] = await once(starter.stdout, "data");
  return { starter, pid: Number(said) };
}

/** Waits until none of the processes runs. */
export async function expectEnded(...pids: number[]): Promise<void> {
  for (const pid of pids) {
    expect(pid).toBeGreaterThan(1);
    await vi.waitFor(
      () => expect(() => process.kill(pid, 0)).toThrow("ESRCH"),
      SYSTEM_WAIT,
    );
  }
}
