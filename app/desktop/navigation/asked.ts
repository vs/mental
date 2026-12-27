import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Place } from "../../host/contract.ts";
import { shownName } from "../../host/raw-name.ts";
import { Failure } from "../failure.ts";
import { answerWithin, diskIsSlow } from "../limit.ts";
import { readableFile } from "../readable.ts";
import type { Document } from "../servers/documents.ts";
import {
  type DocumentSymbol,
  documentSymbols,
  type Position,
} from "../servers/messages.ts";
import type { ServerPool } from "../servers/pool.ts";
import type { Conversation } from "../servers/server.ts";
import type { WorkspaceRepository } from "../trust.ts";
import type { WorkspaceStore } from "../workspaces.ts";
import { documentAt, languageOf, type OpenedFile } from "./places.ts";
import { isInText } from "./symbols.ts";

export interface Navigation {
  store: WorkspaceStore;
  servers: ServerPool;
  /** The folder that ty writes its stubs in. */
  caches: string;
  /** How long the disk has before a server is asked. */
  diskMs?: number;
  /** Aborted once nobody waits for the answer any longer. */
  signal?: AbortSignal;
}

export const DISK_MS = 35_000;

/** The name a server is asked about: its file as it is on disk, and where. */
export interface Asked {
  document: Document;
  position: Position;
}

type Talk<T> = (
  server: Conversation,
  repository: WorkspaceRepository,
) => Promise<T>;

/**
 * Talks with the place's server, or that of the repository `by`, once `prepare`
 * has read what it needs.
 */
export async function converseAbout<T>(
  { store, servers, caches, diskMs = DISK_MS, signal: over }: Navigation,
  place: Place,
  prepare: (asked: Asked) => Promise<Talk<T>>,
  by = place.repository,
): Promise<T> {
  requireAskable(place.path);
  const position = { line: place.line, character: place.column };
  const { answer } = await answerWithin(diskMs, diskIsSlow, async (signal) => {
    const found = await store.withRepository(place.repository, (each) => each);
    const path = resolve(found.path, place.path);
    const file = await readableFile(found, place.path, caches);
    const language = languageOf(place.path);
    const document = await documentAt(path, file, language);
    requireInText(document, position);
    const talk = await prepare({ document, position });
    return store.withRepository(by, (repository) => {
      signal.throwIfAborted();
      return {
        answer: servers.converse(
          repository,
          language,
          (server) => talk(server, repository),
          over,
        ),
      };
    });
  });
  return answer;
}

export function requireAskable(path: string): void {
  if (path.isWellFormed()) return;
  throw new Failure({
    category: "validation",
    message: `The name of ${shownName(path)} isn't UTF-8, so no language server can be asked about the file. Rename it to find declarations and usages from it.`,
  });
}

export function requireInText(
  { path, text }: Document,
  position: Position,
): void {
  if (isInText(text, position)) return;
  throw new Failure({
    category: "validation",
    message: `${path} has no line ${position.line + 1} with a column ${position.character + 1}. It may have changed: open it again.`,
  });
}

export function symbolsOf(
  server: Conversation,
  { document }: OpenedFile,
  limitMs: number,
): Promise<DocumentSymbol[]> {
  server.open(document);
  return server.ask({
    method: "textDocument/documentSymbol",
    params: { textDocument: { uri: uriOf(document) } },
    answer: documentSymbols,
    limitMs,
  });
}

export const uriOf = ({ path }: Document) => pathToFileURL(path).href;
