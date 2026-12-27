import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/** An entry for each write, since two can save one file at the same time. */
const underWay = new Set<{ path: string }>();
let ended = 0;

export function isWriting(): boolean {
  return underWay.size > 0;
}

export function pathsBeingWritten(): string[] {
  return [...new Set([...underWay].map(({ path }) => path))];
}

/** How many writes have ended since the start, failed ones too. */
export function writesEnded(): number {
  return ended;
}

/** After a failure or a crash, `path` holds its old text or the new one. */
export async function writeAtomically(
  path: string,
  text: string,
): Promise<void> {
  const write = { path };
  underWay.add(write);
  try {
    await mkdir(dirname(path), { recursive: true });
    await replace(path, text);
  } finally {
    underWay.delete(write);
    ended += 1;
  }
}

async function replace(path: string, text: string): Promise<void> {
  const beside = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(beside, text, { flush: true });
    await rename(beside, path);
  } catch (error) {
    await rm(beside, { force: true });
    throw error;
  }
}
