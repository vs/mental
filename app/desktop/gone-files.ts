import { lstat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import type { OpenFile } from "../host/contract.ts";
import { isRefused, onDisk } from "./disk-names.ts";
import { asFailure, isMissing } from "./failure.ts";
import { answerWithin, diskIsSlow } from "./limit.ts";
import { readableFile } from "./readable.ts";
import type { WorkspaceRepository } from "./trust.ts";

/**
 * Those of the files that don't come back by themselves: they aren't on the
 * disk, or the app may not open them any more. A file whose repository can't be
 * found, or whose disk doesn't answer within the limit, isn't gone.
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
        // Throws if the folder went meanwhile, and its files only with it.
        if (found.length > 0) await repositoryWith(id);
        return found;
      }).catch(() => []),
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
    await lstat(onDisk(await readableFile(repository, path, caches)));
    return false;
  } catch (error) {
    if (isMissing(error)) return !(await isRefused(repository.path, path));
    const { category } = asFailure(error);
    if (!isAbsolute(path)) return category === "validation";
    const waitsForTrust =
      repository.languages.includes("rust") && !repository.trusted;
    return (
      !waitsForTrust && (category === "validation" || category === "not-found")
    );
  }
}
