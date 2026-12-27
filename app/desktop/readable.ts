import { resolve } from "node:path";
import { shownName } from "../host/raw-name.ts";
import { Access, isInside } from "./access.ts";
import { Failure } from "./failure.ts";
import { libraryFile } from "./libraries/index.ts";
import { standing } from "./libraries/reading.ts";
import { stubsIn } from "./servers/launch.ts";
import type { WorkspaceRepository } from "./trust.ts";

/**
 * The canonical path of a file that the page may read: one of the repository,
 * of its libraries, or of ty's own stubs. `path` is relative to the repository
 * or absolute; for any other, it throws.
 */
export async function readableFile(
  repository: WorkspaceRepository,
  path: string,
  caches: string,
): Promise<string> {
  const file = resolve(repository.path, path);
  const access = new Access();
  access.allow(repository.path);
  access.allow(await standing(stubsIn(caches)));
  return access.check(file).catch(async (refusal: unknown) => {
    if (!file.isWellFormed()) {
      if (isInside(repository.path, file)) throw refusal;
      throw new Failure({
        category: "validation",
        message: `The name of ${shownName(file)} isn't UTF-8, and the app opens such a file only in an added repository. Add the repository that holds it.`,
      });
    }
    const inLibrary = await libraryFile(repository, file);
    if (inLibrary === undefined) throw refusal;
    access.allow(inLibrary);
    return access.check(inLibrary);
  });
}
