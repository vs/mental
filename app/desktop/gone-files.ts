import { lstat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import type { OpenFile } from "../host/contract.ts";
import { isRefused, onDisk } from "./disk-names.ts";
import { asFailure } from "./failure.ts";
import { namesIn, unlessMissing } from "./libraries/reading.ts";
import { answerWithin, diskIsSlow } from "./limit.ts";
import { readableFile } from "./readable.ts";
import type { WorkspaceRepository } from "./trust.ts";

/**
 * Those of the files that don't come back by themselves: they aren't on the
 * disk, or the app may not open them any more. A file whose repository can't be
 * found or whose folder is empty, or whose disk doesn't answer within the
 * limit, isn't gone.
 */
export async function goneFiles(
  files: OpenFile[],
  repositoryWith: (id: string) => Promise<WorkspaceRepository>,
  caches: string,
  limitMs: number,
): Promise<OpenFile[]> {
  const ids = [...new Set(files.map(({ repository }) => repository))];
  const gone = await Promise.all(
    ids.map((id) =>
      answerWithin(limitMs, diskIsSlow, async (signal) => {
        const repository = await repositoryWith(id);
        const found: OpenFile[] = [];
        // In turn, so that a disk that doesn't answer holds one thread.
        for (const file of files.filter((each) => each.repository === id)) {
          signal.throwIfAborted();
          if (await isGone(repository, file.path, caches)) found.push(file);
        }
        if (found.length === 0) return [];
        // Throws if the folder went meanwhile, and its files only with it.
        await repositoryWith(id);
        // Where a volume was, its empty mount point can be left.
        const { length } = await namesIn(repository.path);
        return length === 0 ? [] : found;
      }).catch((error: unknown) => {
        asFailure(error);
        return [];
      }),
    ),
  );
  return gone.flat();
}

async function isGone(
  repository: WorkspaceRepository,
  path: string,
  caches: string,
): Promise<boolean> {
  try {
    const file = await readableFile(repository, path, caches);
    if (await unlessMissing(file, lstat(onDisk(file)))) return false;
    return !(await isRefused(repository.path, path));
  } catch (error) {
    const { category } = asFailure(error);
    if (!isAbsolute(path)) return category === "validation";
    const waitsForTrust =
      repository.languages.includes("rust") && !repository.trusted;
    return (
      !waitsForTrust && (category === "validation" || category === "not-found")
    );
  }
}
