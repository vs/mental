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

/** Whether a path names nothing, or goes on below something that's no folder. */
export function isMissing(error: unknown): boolean {
  return ["ENOENT", "ENOTDIR"].includes(String(errorCode(error)));
}

export function errorCode(error: unknown): unknown {
  return error instanceof Error && "code" in error ? error.code : undefined;
}
