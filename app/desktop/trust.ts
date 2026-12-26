import type { Repository } from "../host/contract.ts";
import { Failure } from "./failure.ts";
import { type RunResult, run, userPath } from "./programs.ts";

const LARGEST_OUTPUT_BYTES = 50_000_000;

/** A repository as it was described, though it can change at any time after. */
export interface LinkedRepository extends Repository {
  /**
   * Calls `start` between two changes of the workspaces, and only if the
   * repository is still linked, at this path, and trusted. What `start` gives
   * isn't awaited while changes wait, so a promise has to be inside an object.
   */
  whileTrusted<T extends object>(start: () => T): Promise<T>;
}

/** Throws unless the user allowed the app to run Cargo and rust-analyzer. */
export function requireTrust({
  path,
  trusted,
}: Pick<Repository, "path" | "trusted">): void {
  if (trusted) return;
  throw new Failure({
    category: "check-failed",
    message: `The app runs Cargo and rust-analyzer in ${path} only once you trust it. They follow settings in that folder and the ones around it, which can make them run any program as you. Trust it if you know who wrote them.`,
  });
}

/** For Cargo, and for what runs it: nothing is downloaded, and no file changes. */
export async function trustedEnvironment(): Promise<NodeJS.ProcessEnv> {
  return {
    ...process.env,
    PATH: await userPath(),
    // rust-analyzer runs Cargo on the standard library with no arguments of ours.
    CARGO_NET_OFFLINE: "true",
    // rustup would download a toolchain that the repository names.
    RUSTUP_AUTO_INSTALL: "0",
    // mise, if it stands in for Cargo, would install what the repository names.
    MISE_AUTO_INSTALL: "0",
    // A tool that the repository marks as `lazy` is installed all the same
    // outside mise's safe mode.
    MISE_SAFE: "1",
    // It would count for more than the repository's `rust-toolchain.toml`.
    RUSTUP_TOOLCHAIN: undefined,
    // Cargo would write what it learns of rustc to an existing `target`.
    CARGO_CACHE_RUSTC_INFO: "0",
    CARGO_TERM_COLOR: "never",
  };
}

/**
 * Runs a program that follows a Rust repository's settings: Cargo, or what
 * rustup starts there by the name of `rustc`.
 */
export async function runTrusted(
  repository: LinkedRepository,
  program: string,
  args: string[],
  timeoutMs: number,
): Promise<RunResult> {
  const env = await trustedEnvironment();
  const { result } = await repository.whileTrusted(() => ({
    result: run(program, args, {
      cwd: repository.path,
      timeoutMs,
      largestBytes: LARGEST_OUTPUT_BYTES,
      env,
      repository: repository.id,
    }),
  }));
  return result;
}
