import { lstat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { HostError, Params, Repository } from "../host/contract.ts";
import { visiblePath, visibleText } from "../host/visible-text.ts";
import { asFailure, Failure } from "./failure.ts";
import { readBytes } from "./files/read.ts";
import { foldersAroundHome, identityOf } from "./libraries/home.ts";
import { librariesOf } from "./libraries/index.ts";
import { LONGEST_PATH, unlessMissing } from "./libraries/reading.ts";
import { NoRepository, type WorkspaceStore } from "./workspaces.ts";

type Asked = Params<"workspace.addLibrary">;

/** Adds the folder only if the library is used from it now, as it was shown. */
export async function addLibrary(
  store: WorkspaceStore,
  asked: Asked,
  signal: AbortSignal,
): Promise<Repository> {
  try {
    await requireUse(store, asked, signal);
    await requireProject(asked.path);
    return await store.addShown(asked.repository, asked.path);
  } catch (error) {
    const failure = asFailure(error);
    const message =
      failure instanceof NoRepository
        ? visibleLines(failure.message)
        : visibleMessage(failure.message, asked.path);
    throw refusal(failure.category, message);
  }
}

/** No name from outside can end a line: only the store's message has lines. */
function visibleMessage(message: string, path: string): string {
  if (!isAbsolute(path)) return visibleText(message);
  return message.split(path).map(visibleText).join(visiblePath(path));
}

const visibleLines = (text: string) =>
  text.split("\n").map(visibleText).join("\n");

async function requireUse(
  store: WorkspaceStore,
  { repository, library, path }: Asked,
  signal: AbortSignal,
): Promise<void> {
  const using = await store.withRepository(repository, (found) => found);
  const { found } = await librariesOf(using, signal);
  const isShown = found.some(
    ({ name, localPath }) => name === library && localPath === path,
  );
  if (isShown) return;
  throw refusal(
    "validation",
    `${library} isn't used from ${path} now, so the app adds nothing. List the libraries of ${using.name} again to see where it comes from.`,
  );
}

/**
 * The path is from a file that anybody can write, so it must lead to what a
 * project is: a folder in a Git repository, and one that isn't the whole home
 * folder's.
 */
async function requireProject(path: string): Promise<void> {
  const aroundHome = await foldersAroundHome();
  const identity = await identityOf(path);
  if (identity === undefined) {
    throw refusal(
      "not-found",
      `There is no folder ${path}. Put it back if it was moved, or install the library again.`,
    );
  }
  if (aroundHome.has(identity)) {
    throw refusal(
      "validation",
      `${path} takes in your whole home folder, so the app doesn't add it. Keep the library in a folder of its own, and install it from there.`,
    );
  }
  for (
    let folder = path;
    !aroundHome.has(await identityOf(folder)) &&
    basename(folder).toLowerCase() !== ".git";
    folder = dirname(folder)
  ) {
    if (await isRepository(folder)) return;
  }
  throw refusal(
    "validation",
    `${path} isn't in a Git repository, so the app doesn't add it from here. Add it in Manage Workspaces if you want to read it.`,
  );
}

/** A worktree's and a submodule's `.git` is a file that names Git's folder. */
async function isRepository(folder: string): Promise<boolean> {
  const mark = join(folder, ".git");
  const read = await readBytes(mark, 2 * LONGEST_PATH);
  const text =
    read.kind === "bytes" ? new TextDecoder().decode(read.bytes) : "";
  const named = /^gitdir: ([^\0\r\n]+)[\r\n]*$/.exec(text)?.[1];
  const head = join(named ? resolve(folder, named) : mark, "HEAD");
  return (await unlessMissing(head, lstat(head))) !== undefined;
}

const refusal = (category: HostError["category"], message: string) =>
  new Failure({ category, message });
