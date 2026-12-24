import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { expect, vi } from "vitest";

/** Writes a shell script that stands in for a program, and gives its path. */
export async function standIn(path: string, body: string): Promise<string> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return path;
}

/** Waits until none of the processes runs. */
export async function expectEnded(...pids: number[]): Promise<void> {
  for (const pid of pids) {
    expect(pid).toBeGreaterThan(1);
    await vi.waitFor(
      () => expect(() => process.kill(pid, 0)).toThrow("ESRCH"),
      {
        timeout: 2_000,
      },
    );
  }
}
