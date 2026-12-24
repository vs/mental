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

export function problemOf(failure: Failure): Problem {
  const { message, command, cargoMessage } = failure;
  if (failure instanceof ServerFailure) {
    const { asksProgram, said } = failure;
    return { message, command, asksProgram, said };
  }
  const said = cargoMessage ? { by: "Cargo", text: cargoMessage } : null;
  return { message, command, asksProgram: false, said };
}
