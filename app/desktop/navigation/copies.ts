import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Language } from "../../host/contract.ts";
import { asFailure, Failure } from "../failure.ts";
import { pythonCopy } from "../libraries/python.ts";
import { normalized } from "../libraries/python-project.ts";
import type { InstalledCopy } from "../libraries/reading.ts";
import { rustCopy } from "../libraries/rust.ts";
import { closestRepository } from "../links.ts";
import { packagesOf, readableLanguages } from "../repository-links.ts";
import { type OpenedFile, openedAt, type Surroundings } from "./places.ts";

const copyIn = { python: pythonCopy, rust: rustCopy };

/**
 * The files of added repositories that an installed file is a copy of, and
 * what couldn't be read to tell. An installer that names an added folder is
 * believed; without one, every repository with a package of the name counts, as
 * it does for the links.
 */
export async function originalsOf(
  { document, path }: OpenedFile,
  surroundings: Surroundings,
): Promise<{ found: OpenedFile[]; problems: Failure[] }> {
  const { repository, around } = surroundings;
  const { language } = document;
  const copy = await copyIn[language](repository, path);
  if (!copy) return { found: [], problems: [] };
  const { localPath } = copy;
  const isInWorkspace =
    localPath !== null && closestRepository(localPath, around);
  const { folders, problems } = isInWorkspace
    ? { folders: [localPath], problems: [] }
    : await foldersNamed(copy, language, surroundings);
  const found = await Promise.all(
    folders.map((folder) => sameModule(copy, folder, language, surroundings)),
  );
  return { found: found.filter((each) => each !== null), problems };
}

/**
 * The folders of the packages of its name, in the added repositories. One that
 * can't be read has a problem only if it has the name itself: any could hold
 * the package, and the links say already that some of theirs can be missing.
 */
async function foldersNamed(
  { name }: InstalledCopy,
  language: Language,
  { around }: Surroundings,
): Promise<{ folders: string[]; problems: Failure[] }> {
  const readable = around.filter((each) =>
    readableLanguages(each).includes(language),
  );
  const problems: Failure[] = [];
  const read = await Promise.all(
    readable.map(async (each) => {
      const listed = await packagesOf(each, language).catch(asFailure);
      if (listed instanceof Failure) {
        if (normalized(each.name) === normalized(name)) problems.push(listed);
        return [];
      }
      return listed.packages
        .filter((found) => found.name === name)
        .map(({ path }) => path)
        .filter((path) => closestRepository(path, around));
    }),
  );
  return { folders: read.flat(), problems };
}

/** The file of the same module, in the package's `src` folder or beside it. */
async function sameModule(
  { file }: InstalledCopy,
  folder: string,
  language: Language,
  surroundings: Surroundings,
): Promise<OpenedFile | null> {
  const candidates =
    language === "rust"
      ? [file]
      : ["src", ""].flatMap((above) =>
          namesOf(file).map((each) => join(above, each)),
        );
  for (const candidate of candidates) {
    const { href } = pathToFileURL(join(folder, candidate));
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
