import type { Project, Source } from "../contract/project.js";
import type { Revision } from "../contract/revision.js";

/** A project's files, with where it lies and its revision when they are known. */
type Loaded = {
  files: Source[];
  dir: string | null;
  revision: string | null;
};

/** Where a project's files come from: `mentaldbg serve`, or a dropped folder. */
export interface ProjectSource {
  load(signal: AbortSignal): Promise<Loaded>;
  /** `null` when the source cannot tell a change. */
  revision(signal: AbortSignal): Promise<string | null>;
}

/** How long a request to `serve` may take. */
const TIMEOUT_MS = 5000;

/** The project `mentaldbg serve` hands out at `base` (`""` for this page's own). */
export function serverSource(base: string): ProjectSource {
  return {
    load: async (signal) => {
      const project = await ask(`${base}/api/project`, signal);
      if (!isProject(project)) throw unreadable("project");
      return {
        files: project.files,
        dir: project.dir,
        revision: project.revision,
      };
    },
    revision: async (signal) => {
      const answer = await ask(`${base}/api/revision`, signal);
      if (!isRevision(answer)) throw unreadable("revision");
      return answer.revision;
    },
  };
}

/** The JSON at `url`, or an error that says what to do; gives up after 5 s. */
async function ask(url: string, signal: AbortSignal): Promise<unknown> {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), TIMEOUT_MS);
  const either = AbortSignal.any([signal, timeout.signal]);
  try {
    const response = await fetch(url, { signal: either, cache: "no-store" });
    if (!response.ok) throw new Error(await response.text());
    return await response.json();
  } catch (error) {
    if (timeout.signal.aborted) {
      throw new Error(
        `mentaldbg serve did not answer within ${TIMEOUT_MS / 1000} s; check that it still runs, or start it again with \`mentaldbg serve\``,
      );
    }
    throw error instanceof Error && error.name !== "TypeError"
      ? error
      : new Error(
          `cannot reach mentaldbg serve (${String(error)}); start it with \`mentaldbg serve\``,
        );
  } finally {
    clearTimeout(timer);
  }
}

function unreadable(what: string): Error {
  return new Error(
    `mentaldbg serve sent a ${what} the viewer cannot read; rebuild both with \`mise run viewer\``,
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isRevision(value: unknown): value is Revision {
  return isRecord(value) && typeof value.revision === "string";
}

function isFile(value: unknown): value is Source {
  return (
    isRecord(value) &&
    typeof value.path === "string" &&
    typeof value.text === "string"
  );
}

function isProject(value: unknown): value is Project {
  return (
    isRecord(value) &&
    typeof value.dir === "string" &&
    typeof value.revision === "string" &&
    Array.isArray(value.files) &&
    value.files.every(isFile)
  );
}

/** What the viewer needs of a dropped folder: the browser's directory entry. */
export type DirectoryLike = Pick<
  FileSystemDirectoryEntry,
  "getFile" | "getDirectory"
>;

/**
 * A project folder dropped on the page: the files of `.mental/model/`, the
 * anchors and diagnostics, and every file an anchor names by a plain relative
 * path. A folder says nothing about changes, and has no path the page knows.
 */
export function folderSource(folder: DirectoryLike): ProjectSource {
  return {
    load: async () => {
      const read = (path: string) => text(folder, path);
      const model = await names(folder, ".mental/model").catch(() => {
        throw new Error(
          "the folder has no `.mental/model/`; run `mentalc build` in it first, then drop it again",
        );
      });
      const files: Source[] = [];
      for (const path of [
        ...model.map((name) => `.mental/model/${name}`),
        ".mental/anchors.jsonl",
        ".mental/diagnostics.jsonl",
      ]) {
        const found = await read(path);
        if (found !== null) files.push({ path, text: found });
      }
      const anchors =
        files.find((file) => file.path === ".mental/anchors.jsonl")?.text ?? "";
      for (const path of anchoredPaths(anchors)) {
        const found = await read(path);
        if (found !== null) files.push({ path, text: found });
      }
      return { files, dir: null, revision: null };
    },
    revision: async () => null,
  };
}

/** The text of the file at `path` in `folder`, or `null` when it cannot be read. */
function text(folder: DirectoryLike, path: string): Promise<string | null> {
  return new Promise((resolve) => {
    folder.getFile(
      path,
      {},
      (entry) => {
        if (!isFileEntry(entry)) return resolve(null);
        entry.file(
          (file) => file.text().then(resolve, () => resolve(null)),
          () => resolve(null),
        );
      },
      () => resolve(null),
    );
  });
}

/** The names of the files in the folder at `path`. */
function names(folder: DirectoryLike, path: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    folder.getDirectory(
      path,
      {},
      (entry) => {
        if (!isDirectoryEntry(entry))
          return reject(new Error(`${path} is not a folder`));
        entry.createReader().readEntries(
          (entries) =>
            resolve(
              entries
                .filter((each) => each.isFile)
                .map((each) => each.name)
                .sort(),
            ),
          reject,
        );
      },
      reject,
    );
  });
}

function isFileEntry(entry: FileSystemEntry): entry is FileSystemFileEntry {
  return entry.isFile && "file" in entry;
}

function isDirectoryEntry(
  entry: FileSystemEntry,
): entry is FileSystemDirectoryEntry {
  return entry.isDirectory && "createReader" in entry;
}

/**
 * The paths anchors name that are relative and hold only plain names, each
 * once. Lines that do not read name nothing: the core reports them.
 */
function anchoredPaths(anchors: string): string[] {
  const paths = new Set<string>();
  for (const line of anchors.split("\n")) {
    let anchor: unknown;
    try {
      anchor = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(anchor) || typeof anchor.path !== "string") continue;
    const parts = anchor.path.split("/");
    if (parts.every((part) => part !== "" && part !== "." && part !== ".."))
      paths.add(anchor.path);
  }
  return [...paths].sort();
}
