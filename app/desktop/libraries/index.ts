import { join } from "node:path";
import type { Libraries, Repository } from "../../host/contract.ts";
import { isInside } from "../access.ts";
import { Failure } from "../failure.ts";
import { pythonLibraries } from "./python.ts";
import { canonicalPath } from "./reading.ts";

/** What can't be read in the repository is a problem, never an error. */
export async function librariesOf({
  languages,
  path,
}: Repository): Promise<Libraries> {
  if (!languages.includes("python")) return { found: [], problem: null };
  try {
    return await pythonLibraries(path);
  } catch (error) {
    if (!(error instanceof Failure)) throw error;
    return { found: [], problem: { message: error.message, command: null } };
  }
}

/**
 * The canonical path of a file that a library of the repository lists, or
 * `undefined`. The repository's own text says what is listed, so a link leads
 * no further than the folder of the library or uv's cache of packages.
 */
export async function libraryFile(
  repository: Repository,
  path: string,
): Promise<string | undefined> {
  const { found } = await librariesOf(repository);
  for (const { root, files } of found) {
    const file = path.slice(root.length + 1);
    if (path !== join(root, file) || !files.includes(file)) continue;
    const canonical = (await canonicalPath(path)) ?? path;
    if (isInside(root, canonical) || isInCache(canonical, file)) {
      return canonical;
    }
  }
  return undefined;
}

/** uv can link each file of a library to its own copy in `archive-v0/<id>`. */
function isInCache(path: string, file: string): boolean {
  const end = `/${file}`;
  return (
    path.endsWith(end) &&
    /\/archive-v\d+\/[^/]+$/.test(path.slice(0, -end.length))
  );
}
