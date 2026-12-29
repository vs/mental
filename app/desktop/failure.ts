import type { HostError } from "../host/contract.ts";

/** An error the page can show as it is: what failed and how to fix it. */
export class Failure extends Error {
  readonly category: HostError["category"];
  /** What to run in a terminal to fix it. */
  readonly command: string | null;
  /** What Cargo said, when it is what failed. */
  readonly cargoMessage: string | null;

  constructor(
    { category, message }: HostError,
    command: string | null = null,
    cargoMessage: string | null = null,
  ) {
    super(message);
    this.category = category;
    this.command = command;
    this.cargoMessage = cargoMessage;
  }
}

/** Throws an error that isn't a `Failure` on: it is the app's own mistake. */
export function asFailure(error: unknown): Failure {
  if (error instanceof Failure) return error;
  throw error;
}

/**
 * Whether a path names nothing: it goes on below something that's no folder, is
 * longer than the system lets one be, or has a name that its disk refuses.
 */
export function isMissing(error: unknown): boolean {
  const codes = ["ENOENT", "ENOTDIR", "ENAMETOOLONG", "EINVAL", "EILSEQ"];
  return codes.includes(String(errorCode(error)));
}

export function errorCode(error: unknown): unknown {
  return error instanceof Error && "code" in error ? error.code : undefined;
}

const folderFix = "Make it a folder you can read and write to";
const spaceFix = "Free some space on its disk";
const fixes = new Map<unknown, string>([
  ["EACCES", folderFix],
  ["EPERM", folderFix],
  ["EROFS", folderFix],
  ["EEXIST", folderFix],
  ["ENOTDIR", folderFix],
  ["ENOSPC", spaceFix],
  ["EDQUOT", spaceFix],
]);

/** An error without a known fix is given back as it is. `next` follows the fix. */
export function folderFailure(
  folder: string,
  action: "read" | "written",
  error: unknown,
  next = "try again",
): unknown {
  const fix = fixes.get(errorCode(error));
  if (fix === undefined) return error;
  return new Failure({
    category: "unavailable",
    message: `${folder} can't be ${action}: ${error}. ${fix}, then ${next}.`,
  });
}
