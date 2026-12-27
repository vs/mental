import { lstat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { HostError, Params, Repository } from "../host/contract.ts";
import { visibleText } from "../host/visible-text.ts";
import { Failure } from "./failure.ts";
import { foldersAroundHome, identityOf } from "./libraries/home.ts";
import { librariesOf } from "./libraries/index.ts";
import { unlessMissing } from "./libraries/reading.ts";
import type { WorkspaceStore } from "./workspaces.ts";

/** Adds the folder only if the library is used from it now, as it was shown. */
export async function addLibrary(
  store: WorkspaceStore,
  { repository, library, path }: Params<"workspace.addLibrary">,
  signal: AbortSignal,
): Promise<Repository> {
  const using = await store.withRepository(repository, (found) => found);
  const { found } = await librariesOf(using, signal);
  const isShown = found.some(
    ({ name, localPath }) => name === library && localPath === path,
  );
  if (!isShown) {
    throw refusal(
      "validation",
      `${visibleText(library)} isn't used from ${visibleText(path)} now, so the app adds nothing. List the libraries of ${using.name} again to see where it comes from.`,
    );
  }
  await requireProject(path);
  return store.addShown(repository, path);
}

/**
 * The path is from a file that anybody can write, so it must lead to what a
 * project is: a folder in a Git repository, and one that isn't the whole home
 * folder's.
 */
async function requireProject(path: string): Promise<void> {
  const shown = visibleText(path);
  const aroundHome = await foldersAroundHome();
  const identity = await identityOf(path);
  if (identity === undefined) {
    throw refusal(
      "not-found",
      `There is no folder ${shown}. Put it back if it was moved, or install the library again.`,
    );
  }
  if (aroundHome.has(identity)) {
    throw refusal(
      "validation",
      `${shown} takes in your whole home folder, so the app doesn't add it. Keep the library in a folder of its own, and install it from there.`,
    );
  }
  for (
    let folder = path;
    !aroundHome.has(await identityOf(folder));
    folder = dirname(folder)
  ) {
    const mark = join(folder, ".git");
    if (await unlessMissing(mark, lstat(mark))) return;
  }
  throw refusal(
    "validation",
    `${shown} isn't in a Git repository, so the app doesn't add it from here. Add it in Manage Workspaces if you want to read it.`,
  );
}

const refusal = (category: HostError["category"], message: string) =>
  new Failure({ category, message });
