import type { HostError, ServerStatus } from "../../host/contract.ts";
import { Failure } from "../failure.ts";

type Problem = NonNullable<ServerStatus["problem"]>;

type Details = Partial<Pick<Problem, "command" | "asksProgram" | "said">>;

/** Why a language server doesn't run, with all that its problem shows. */
export class ServerFailure extends Failure {
  readonly asksProgram: boolean;
  readonly said: Problem["said"];

  constructor(
    error: HostError,
    { command = null, asksProgram = false, said = null }: Details = {},
  ) {
    super(error, command);
    this.asksProgram = asksProgram;
    this.said = said;
  }
}

/** The server that was asked has ended. The next one can be asked the same. */
export class Gone extends ServerFailure {}

/** It ended by itself, or in a way that leaves nothing else to do. */
export class Crash extends Gone {}

/** Between two warnings, but not between Cargo's error and its cause. */
const NEXT_WARNING = /\n\n(?!Caused by:)/;

/** Cargo names `--offline` for other causes too, but not in these words. */
const IS_OFFLINE = /offline mode \(|--offline was specified/;

/** Many times what the warnings of a large workspace take. */
const MOST_CHARACTERS_READ = 100_000;

const FETCH_STANDARD_CRATES =
  'RUSTC_BOOTSTRAP=1 cargo fetch --locked --manifest-path "$(rustc --print sysroot)/lib/rustlib/src/rust/library/Cargo.toml"';

/** What rust-analyzer lacks, by its warning, where it can answer the rest. */
export function lackOf(
  root: string,
  warning: string | null | undefined,
): Failure | null {
  const lacksCrates = (warning ?? "")
    .slice(0, MOST_CHARACTERS_READ)
    .split(NEXT_WARNING)
    .some(
      (each) =>
        each.includes("dependencies for sysroot of ") && IS_OFFLINE.test(each),
    );
  if (!lacksCrates) return null;
  return new Failure(
    {
      category: "unavailable",
      message: `rust-analyzer doesn't find most of Rust's standard library from ${root}, because the crates that the library needs aren't downloaded. Run this command in ${root}, then restart rust-analyzer.`,
    },
    FETCH_STANDARD_CRATES,
  );
}

export function problemOf(failure: Failure): Problem {
  const { message, command, cargoMessage } = failure;
  if (failure instanceof ServerFailure) {
    const { asksProgram, said } = failure;
    return { message, command, asksProgram, said };
  }
  const said = cargoMessage ? { by: "Cargo", text: cargoMessage } : null;
  return { message, command, asksProgram: false, said };
}
