import { extname, relative } from "node:path";
import { fileURLToPath, fileURLToPathBuffer } from "node:url";
import { filePath, type Language, type Place } from "../../host/contract.ts";
import { nameFrom } from "../../host/raw-name.ts";
import { asFailure, Failure } from "../failure.ts";
import { readSource } from "../files/read.ts";
import { pythonLibraryFile } from "../libraries/python.ts";
import { standing } from "../libraries/reading.ts";
import { closestRepository } from "../links.ts";
import { readableFile } from "../readable.ts";
import type { Document } from "../servers/documents.ts";
import type { Position } from "../servers/messages.ts";
import type { WorkspaceRepository } from "../trust.ts";

/** A file as `files.read` takes it, and as a server reads it from the app. */
export interface OpenedFile extends Pick<Place, "repository" | "path"> {
  document: Document;
}

export function placeAt(
  { repository, path }: OpenedFile,
  { line, character }: Position,
): Place {
  return { repository, path, line, column: character };
}

const LANGUAGES = new Map<string, Language>([
  [".py", "python"],
  [".pyi", "python"],
  [".rs", "rust"],
]);

export function languageOf(path: string): Language {
  const language = LANGUAGES.get(extname(path));
  if (language) return language;
  throw new Failure({
    category: "validation",
    message: `${path} isn't Python or Rust: the app finds declarations in Python and Rust files only. Open one of those.`,
  });
}

/** The file at a path, whose text is read from `file`. Throws without text. */
export async function documentAt(
  path: string,
  file: string,
  language: Language,
): Promise<Document> {
  const read = await readSource(file);
  if (read.kind === "text") return { path, language, text: read.text };
  if (read.kind === "deleted") {
    throw new Failure({
      category: "not-found",
      message: `${path} is gone. Put it back, or open another file.`,
    });
  }
  const why = read.kind === "too-large" ? "is too large" : "isn't text";
  throw new Failure({
    category: "validation",
    message: `${path} ${why}, so the app doesn't open it. Open another file.`,
  });
}

/** What a server may name, for a repository that it was asked for. */
export interface Surroundings {
  repository: WorkspaceRepository;
  /** The repositories of its workspace, itself included. */
  around: WorkspaceRepository[];
  caches: string;
}

/** The file at the address that a server names, or why it can't be opened. */
export async function openedAt(
  uri: string,
  language: Language,
  surroundings: Surroundings,
): Promise<OpenedFile | Failure> {
  try {
    const path = pathOf(uri);
    const { file, ...place } = await placeOf(path, surroundings);
    return { ...place, document: await documentAt(path, file, language) };
  } catch (error) {
    return asFailure(error);
  }
}

/** `undefined` for the address of anything but a file on this computer. */
export function filePathOf(uri: string): string | undefined {
  try {
    return filePath.safeParse(fileURLToPath(uri)).data;
  } catch {
    return undefined;
  }
}

/** The path of a file whose name isn't UTF-8, `undefined` for any other. */
export function rawPathOf(uri: string): string | undefined {
  try {
    const path = nameFrom(fileURLToPathBuffer(uri));
    return path.isWellFormed() ? undefined : path;
  } catch {
    return undefined;
  }
}

function pathOf(uri: string): string {
  const path = filePathOf(uri);
  if (path !== undefined) return path;
  throw new Failure({
    category: "unavailable",
    message: `The declaration is at ${uri.slice(0, 200)}, which isn't a file on this computer, so the app can't open it. Search by its name to see where else it is declared.`,
  });
}

/** A file in an environment is a library's, though a repository holds it. */
async function placeOf(
  path: string,
  { repository, around, caches }: Surroundings,
): Promise<Pick<Place, "repository" | "path"> & { file: string }> {
  const { id } = repository;
  const installed = await pythonLibraryFile(repository, path).catch(asFailure);
  if (typeof installed === "string") {
    return { repository: id, path, file: installed };
  }
  const file = await standing(path);
  const holder = closestRepository(file, around);
  if (holder) {
    return { repository: holder.id, path: relative(holder.path, file), file };
  }
  await readableFile(repository, file, caches);
  return { repository: id, path: file, file };
}
