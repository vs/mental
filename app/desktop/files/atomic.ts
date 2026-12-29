import { randomUUID } from "node:crypto";
import { mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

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

/** The name of the file that `replace` writes beside `path`. */
const LEFTOVER = /^(.+)\.[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.tmp$/;

/**
 * Removes what writes in the folder left behind when the app was killed during
 * them. Only for the one app that writes there. What can't be removed does no
 * harm, and the next start tries again.
 */
export async function removeLeftovers(folder: string): Promise<void> {
  const names = await readdir(folder).catch(() => []);
  const written = pathsBeingWritten();
  await Promise.allSettled(
    names
      .filter((name) => {
        const path = LEFTOVER.exec(name)?.[1];
        return path !== undefined && !written.includes(join(folder, path));
      })
      .map((name) => rm(join(folder, name))),
  );
}
