import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

let writing = 0;

export function isWriting(): boolean {
  return writing > 0;
}

/** After a failure or a crash, `path` holds its old text or the new one. */
export async function writeAtomically(
  path: string,
  text: string,
): Promise<void> {
  writing += 1;
  try {
    await mkdir(dirname(path), { recursive: true });
    await replace(path, text);
  } finally {
    writing -= 1;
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
