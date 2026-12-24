import type { Repository } from "../host/contract.ts";
import { Failure } from "./failure.ts";
import { type RunResult, run, userPath } from "./programs.ts";

const LARGEST_OUTPUT_BYTES = 50_000_000;

/** Throws unless the user allowed the app to run Cargo and rust-analyzer. */
function requireTrust({ path, trusted }: Repository): void {
  if (trusted) return;
  throw new Failure({
    category: "check-failed",
    message: `The app runs Cargo and rust-analyzer in ${path} only once you trust it. They follow settings in that folder and the ones around it, which can make them run any program as you. Trust it if you know who wrote them.`,
  });
}

/**
 * Runs a program that follows a Rust repository's settings: Cargo, or what
 * rustup starts there by the name of `rustc`.
 */
export async function runTrusted(
  repository: Repository,
  program: string,
  args: string[],
  timeoutMs: number,
): Promise<RunResult> {
  requireTrust(repository);
  const env = {
    ...process.env,
    PATH: await userPath(),
    // rustup would download a toolchain that the repository names.
    RUSTUP_AUTO_INSTALL: "0",
    // It would count for more than the repository's `rust-toolchain.toml`.
    RUSTUP_TOOLCHAIN: undefined,
    // Cargo would write what it learns of rustc to an existing `target`.
    CARGO_CACHE_RUSTC_INFO: "0",
    CARGO_TERM_COLOR: "never",
  };
  return run(program, args, {
    cwd: repository.path,
    timeoutMs,
    largestBytes: LARGEST_OUTPUT_BYTES,
    env,
  });
}
