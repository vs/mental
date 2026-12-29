import type { Library, Repository } from "../../host/contract.ts";

const INDIRECT = "Indirect";
const STANDARD = "Standard library";

/** The folders that hold libraries, and so aren't a library's own. */
export const librarySections = [INDIRECT, STANDARD];

/** The files of a repository's libraries, as a tree shows them. */
export interface LibraryFiles {
  /** Those of one folder follow each other. */
  paths: string[];
  /** The absolute path of the file at the same place in `paths`. */
  files: string[];
}

/** The direct libraries come first, then the indirect and the standard one. */
export function libraryFiles(found: Library[]): LibraryFiles {
  const direct = found.filter((each) => each.direct);
  const others = found.filter((each) => !each.direct);
  const timesNamed = new Map<string, number>();
  const shown = [...direct, ...others].flatMap((library) => {
    const name = folderOf(library);
    const times = (timesNamed.get(name) ?? 0) + 1;
    timesNamed.set(name, times);
    const folder = times === 1 ? name : `${name} (${times})`;
    return library.files.map((file) => ({
      path: `${folder}/${file}`,
      file: `${library.root}/${file}`,
    }));
  });
  return {
    paths: shown.map(({ path }) => path),
    files: shown.map(({ file }) => file),
  };
}

function folderOf({ name, version, direct, standard }: Library): string {
  const own = `${name} ${version}`;
  if (direct) return own;
  return `${standard ? STANDARD : INDIRECT}/${own}`;
}

export type OutsideLibrary = Library & { localPath: string };

/** The libraries used from a folder that no repository holds, one a folder. */
export function outsideLibraries(
  found: Library[],
  repositories: Repository[],
): OutsideLibrary[] {
  const roots = repositories.map(({ path }) => path.replace(/\/?$/, "/"));
  const isOutside = (library: Library): library is OutsideLibrary => {
    const { localPath } = library;
    if (localPath === null) return false;
    return !roots.some((root) => `${localPath}/`.startsWith(root));
  };
  const outside = found.filter(isOutside);
  return outside.filter(
    ({ localPath }, at) =>
      outside.findIndex((each) => each.localPath === localPath) === at,
  );
}

/** Whether a changed path in a repository can change whether it has libraries. */
export function changesLanguages(path: string): boolean {
  return ["", "pyproject.toml", "Cargo.toml"].includes(path);
}

/** Whether a changed path in a repository can change what its libraries are. */
export function changesLibraries(path: string): boolean {
  return (
    /^((pyproject\.toml|uv\.lock|\.venv)?$|\.venv\/)/.test(path) ||
    /^((.*\/)?Cargo\.toml|Cargo\.lock|rust-toolchain(\.toml)?|\.cargo(\/config(\.toml)?)?)$/.test(
      path,
    )
  );
}
