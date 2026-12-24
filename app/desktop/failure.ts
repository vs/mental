import type { HostError } from "../host/contract.ts";

/** An error the page can show as it is: what failed and how to fix it. */
export class Failure extends Error {
  readonly category: HostError["category"];

  constructor({ category, message }: HostError) {
    super(message);
    this.category = category;
  }
}

/** Whether a path names nothing, or goes on below something that's no folder. */
export function isMissing(error: unknown): boolean {
  return ["ENOENT", "ENOTDIR"].includes(String(errorCode(error)));
}

export function errorCode(error: unknown): unknown {
  return error instanceof Error && "code" in error ? error.code : undefined;
}
