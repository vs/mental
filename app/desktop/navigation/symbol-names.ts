import assert from "node:assert/strict";
import { realpath } from "node:fs/promises";
import { relative } from "node:path";
import { type Language, MOST_NAMES } from "../../host/contract.ts";
import { isMissing } from "../failure.ts";
import { IN_LIBRARIES } from "../libraries/python.ts";
import { closestRepository } from "../links.ts";
import { MOST_SYMBOLS } from "../servers/launch.ts";
import {
  type DocumentSymbol,
  documentSymbols,
  type WorkspaceSymbol,
  workspaceSymbols,
} from "../servers/messages.ts";
import type { WorkspaceRepository } from "../trust.ts";
import { filePathOf } from "./places.ts";
import { type NamedSymbol, rankSymbols } from "./search.ts";
import type { Asking } from "./searching.ts";
import { findDeclared } from "./symbols.ts";

/** What one repository has for a query. */
export interface Names<Name> {
  /** Its best, and no more than one search shows. */
  best: Name[];
  count: number;
  /** Whether a server left some out at its limit. */
  isCut: boolean;
}

interface Where {
  language: Language;
  repository: WorkspaceRepository;
  /** The repositories whose servers of this language are asked. */
  asked: WorkspaceRepository[];
  /** All of the workspace. */
  around: WorkspaceRepository[];
}

/** The protocol's numbers for what ty and rust-analyzer find. */
const KINDS = new Map([
  [2, "module"],
  [4, "crate"],
  [5, "class"],
  [6, "method"],
  [7, "property"],
  [8, "field"],
  [9, "constructor"],
  [10, "enum"],
  [11, "trait"],
  [12, "function"],
  [13, "variable"],
  [14, "constant"],
  [22, "variant"],
  [23, "struct"],
  [26, "type"],
]);

/**
 * The symbols that a repository's server finds, without those of a repository
 * added inside it, whose own server is asked. ty gives no container, and the
 * start of the whole declaration instead of its name's: the file's tree has both.
 */
export async function symbolsIn(
  { server, limitMs }: Asking,
  where: Where,
  query: string,
): Promise<Names<NamedSymbol>> {
  const look = async ({ uri, path }: Candidate) => {
    const file = await repositoryFile(path, where);
    if (!file) return null;
    const symbols = await server.ask({
      method: "textDocument/documentSymbol",
      params: { textDocument: { uri } },
      answer: documentSymbols,
      limitMs,
    });
    return { ...file, symbols };
  };
  const files = new Map<string, ReturnType<typeof look>>();
  const named = async (candidate: Candidate) => {
    const looked = files.get(candidate.uri) ?? look(candidate);
    files.set(candidate.uri, looked);
    const file = await looked;
    return file && declaredIn(file, candidate.given);
  };

  const found = await server.ask({
    method: "workspace/symbol",
    params: { query },
    answer: workspaceSymbols,
    limitMs,
  });
  const ranked = rankSymbols(candidatesOf(found, where));
  const best = new Map<string, NamedSymbol>();
  let count = ranked.length;
  for (let next = 0; next < ranked.length && best.size < MOST_NAMES; ) {
    const some = ranked.slice(next, next + MOST_NAMES - best.size);
    next += some.length;
    const places = await Promise.all(some.map(named));
    for (const each of places) {
      const key = JSON.stringify(each?.place);
      if (each === null || best.has(key)) count -= 1;
      else best.set(key, each);
    }
  }
  const isCut = where.language === "rust" && found.length >= MOST_SYMBOLS;
  return { best: [...best.values()], count, isCut };
}

interface Candidate extends NamedSymbol {
  uri: string;
  /** Of its file, as the server named it. */
  path: string;
  given: WorkspaceSymbol;
}

/** By their address alone: the disk is asked only about those that are shown. */
function candidatesOf(
  found: WorkspaceSymbol[],
  { repository, asked }: Where,
): Candidate[] {
  const paths = new Map<string, string | null>();
  const pathIn = (uri: string) => {
    const path = filePathOf(uri);
    const isOwn =
      path !== undefined &&
      !IN_LIBRARIES.test(path) &&
      closestRepository(path, asked) === repository;
    return isOwn ? path : null;
  };
  return found.flatMap((given) => {
    const { uri, range } = given.location;
    const path = paths.has(uri) ? paths.get(uri) : pathIn(uri);
    paths.set(uri, path ?? null);
    if (!path) return [];
    const { line, character } = range.start;
    const place = {
      repository: repository.id,
      path: relative(repository.path, path),
      line,
      column: character,
    };
    return [{ place, symbol: symbolOf(given), uri, path, given }];
  });
}

/** `null` for one that is gone, or that a symbolic link leads out of the repository. */
async function repositoryFile(
  path: string,
  { repository, asked, around }: Where,
) {
  const file = await realpath(path).catch((error: unknown) =>
    isMissing(error) ? undefined : path,
  );
  if (file === undefined || closestRepository(file, asked) !== repository) {
    return null;
  }
  const holder = closestRepository(file, around);
  assert(holder !== null, "The asked repositories are of the workspace.");
  return { repository: holder.id, path: relative(holder.path, file) };
}

function declaredIn(
  {
    symbols,
    ...file
  }: Pick<NamedSymbol["place"], "repository" | "path"> & {
    symbols: DocumentSymbol[];
  },
  given: WorkspaceSymbol,
): NamedSymbol {
  const { start } = given.location.range;
  const declared = findDeclared(symbols, given.name, start);
  const { line, character } = declared?.position ?? start;
  const symbol = symbolOf(given);
  return {
    place: { ...file, line, column: character },
    symbol: {
      ...symbol,
      container: symbol.container ?? declared?.container ?? null,
    },
  };
}

function symbolOf({ name, kind, containerName }: WorkspaceSymbol) {
  return {
    name,
    kind: KINDS.get(kind) ?? "symbol",
    container: containerName ?? null,
  };
}
