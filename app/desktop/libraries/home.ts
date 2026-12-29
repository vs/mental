import { stat } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { canonicalPath, unlessMissing } from "./reading.ts";

/** Where macOS keeps `/Users`, below folders that a path to it doesn't name. */
const DATA_VOLUME = "/System/Volumes/Data";

/**
 * The identities of the home folder and of every folder that holds it: the one
 * that HOME names, and the account's, since HOME can be empty or lead nowhere.
 */
export async function foldersAroundHome(): Promise<Set<string | undefined>> {
  const named = [homedir(), userInfo().homedir].filter(isAbsolute);
  const homes = await Promise.all(
    named.map(async (home) => (await canonicalPath(home)) ?? home),
  );
  return identitiesAround(homes);
}

/** The identities of these folders and of every folder that holds one. */
export async function identitiesAround(
  folders: string[],
): Promise<Set<string | undefined>> {
  const around = folders
    .flatMap((folder) => [folder, join(DATA_VOLUME, folder)])
    .flatMap(withFoldersAbove);
  return new Set(await Promise.all(around.map(identityOf)));
}

function withFoldersAbove(folder: string): string[] {
  const above = dirname(folder);
  return above === folder ? [folder] : [folder, ...withFoldersAbove(above)];
}

/**
 * The same for every path to a folder: macOS has some that aren't symbolic
 * links. With the last slash, `/.nofollow` is the top folder, as it is for what
 * is in it.
 */
export async function identityOf(folder: string): Promise<string | undefined> {
  const found = await unlessMissing(
    folder,
    stat(`${folder}/`, { bigint: true }),
  );
  return found && `${found.dev} ${found.ino}`;
}
