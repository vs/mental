import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Failure } from "../failure.ts";
import { pythonCopy } from "../libraries/python.ts";
import { closestRepository } from "../links.ts";
import { type OpenedFile, openedAt, type Surroundings } from "./places.ts";

/**
 * The file of an added repository that an installed file is a copy of: the one
 * of the same module, in the `src` folder of the package or beside it. Cargo
 * copies nothing out of a folder.
 */
export async function originalOf(
  { document, path }: OpenedFile,
  surroundings: Surroundings,
): Promise<OpenedFile | null> {
  const { language } = document;
  if (language !== "python") return null;
  const copy = await pythonCopy(surroundings.repository, path);
  const folder = copy?.localPath;
  if (!folder || !closestRepository(folder, surroundings.around)) return null;
  const names = namesOf(copy.file);
  for (const name of [...names.map((each) => join("src", each)), ...names]) {
    const { href } = pathToFileURL(join(folder, name));
    const opened = await openedAt(href, language, surroundings);
    if (!(opened instanceof Failure)) return opened;
    if (opened.category !== "not-found") throw opened;
  }
  return null;
}

/** A Python module can become a package, and a package a module. */
export function namesOf(file: string): string[] {
  const START = "/__init__.py";
  if (file.endsWith(START)) return [file, `${file.slice(0, -START.length)}.py`];
  return file.endsWith(".py") ? [file, `${file.slice(0, -3)}${START}`] : [file];
}
