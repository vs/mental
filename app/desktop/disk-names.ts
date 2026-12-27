import { lstat, statfs } from "node:fs/promises";
import { resolve } from "node:path";
import { bytesOfName, shownName } from "../host/raw-name.ts";
import { errorCode, Failure, isMissing } from "./failure.ts";

/** What a disk is asked with: as a string, a name that isn't UTF-8 is another. */
export function onDisk(path: string): string | Buffer {
  return path.isWellFormed() ? path : Buffer.from(bytesOfName(path));
}

/** Whether the disk of `folder` can't hold a file named `path` in it at all. */
export async function isRefused(
  folder: string,
  path: string,
): Promise<boolean> {
  if (path.isWellFormed()) return false;
  const code = await lstat(onDisk(resolve(folder, path))).catch(errorCode);
  if (code === "EINVAL" || code === "EILSEQ") return true;
  // Asked for such a name, a Mac's own disk only says that there is none.
  if (code !== "ENOENT" || process.platform !== "darwin") return false;
  try {
    return (await statfs(folder)).type === (await statfs("/")).type;
  } catch (error) {
    if (isMissing(error)) return false;
    throw unreadable(folder, error);
  }
}

export function unreadable(path: string, error: unknown): Failure {
  return new Failure({
    category: "unavailable",
    message: `${shownName(path)} can't be read: ${error}. Make it readable for you, then try again.`,
  });
}
