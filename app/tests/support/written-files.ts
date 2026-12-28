import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/** Writes a file, with every folder on its way. */
export async function put(path: string, content: string | Buffer = "") {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
}

/** Writes each text to its path in the folder, whose subfolders it makes. */
export async function writeFiles(
  folder: string,
  files: Record<string, string>,
): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    await put(join(folder, path), text);
  }
}
