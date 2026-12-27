import { join } from "node:path";
import { pythonRoot } from "../libraries/python-project.ts";
import { cargoMessage } from "../libraries/cargo-message.ts";
import { Reader } from "../libraries/reading.ts";
import { cargoMetadata } from "../libraries/rust.ts";
import { Failure } from "../failure.ts";
import { type LastingProgram, startLasting } from "../programs.ts";
import {
  type WorkspaceRepository,
  runTrusted,
  trustedEnvironment,
} from "../trust.ts";
import { ServerFailure } from "./failures.ts";

/** A language server that has just started, and what it has to be told first. */
export interface Launched extends LastingProgram {
  root: string;
  initializationOptions: object;
  capabilities: object;
  /** Whether it loads the repository, and says when it's done. */
  loads: boolean;
}

/** Without it, a server lists symbols without what is around them. */
const SHOWS_TREES = {
  textDocument: {
    documentSymbol: { hierarchicalDocumentSymbolSupport: true },
  },
};

/** Where ty puts its own stubs, in the folder for caches that it is given. */
export function stubsIn(caches: string): string {
  return join(caches, "ty/vendored");
}

/**
 * ty only reads the repository, so it starts in any. It starts nothing once the
 * signal is aborted. In `caches` it writes the stubs that it answers with,
 * which would go to the user's home folder otherwise.
 */
export async function launchTy(
  program: string,
  caches: string,
  repository: WorkspaceRepository,
  signal: AbortSignal,
): Promise<Launched> {
  const root = await pythonRoot(repository.path, new Reader());
  signal.throwIfAborted();
  const started = await startLasting(program, ["server"], {
    cwd: root,
    repository: repository.id,
    env: {
      ...process.env,
      // Each would count for more than the repository's own `.venv`.
      VIRTUAL_ENV: undefined,
      CONDA_PREFIX: undefined,
      XDG_CACHE_HOME: caches,
    },
  });
  return {
    ...started,
    root,
    // Without it, a setting or a variable can have ty run uv.
    initializationOptions: { untrustedWorkspace: true, diagnosticMode: "off" },
    capabilities: SHOWS_TREES,
    loads: false,
  };
}

/** The settings that keep it from running a repository's code. */
const RUNS_NO_CODE = {
  checkOnSave: false,
  cargo: {
    buildScripts: { enable: false },
    extraArgs: ["--locked"],
  },
  procMacro: { enable: false },
};

/** One letter finds about as many in the largest repositories. */
export const MOST_SYMBOLS = 10_000;

/** Cargo has to know the repository first: its words name what is missing. */
export async function launchRustAnalyzer(
  picked: string | null,
  repository: WorkspaceRepository,
  versionLimitMs: number,
  signal: AbortSignal,
): Promise<Launched> {
  await cargoMetadata(repository);
  await requireWorking(picked, repository, versionLimitMs);
  const env = await trustedEnvironment();
  const { path: root, id } = repository;
  const { starting } = await repository.whileTrusted(() => {
    signal.throwIfAborted();
    const options = { cwd: root, env, repository: id };
    return {
      starting: startLasting(picked ?? "rust-analyzer", [], options),
    };
  });
  return {
    ...(await starting),
    root,
    initializationOptions: {
      ...RUNS_NO_CODE,
      diagnostics: { enable: false },
      // Ready then means that the first answer doesn't wait for the libraries.
      cachePriming: { enable: true },
      // It finds only types without this, and no more than 128 of them.
      workspace: {
        symbol: { search: { kind: "all_symbols", limit: MOST_SYMBOLS } },
      },
    },
    capabilities: {
      ...SHOWS_TREES,
      experimental: { serverStatusNotification: true },
    },
    loads: true,
  };
}

const INSTALL = "rustup component add rust-analyzer";

/** rustup has a program of that name also where rust-analyzer is missing. */
async function requireWorking(
  picked: string | null,
  repository: WorkspaceRepository,
  limitMs: number,
): Promise<void> {
  const { path } = repository;
  const program = picked ?? "rust-analyzer";
  const args = ["--version"];
  const run = await runTrusted(repository, program, args, limitMs).catch(
    (error: unknown) => {
      if (!(error instanceof Failure)) throw error;
      if (error.cause === undefined) {
        throw notWorking(`${error.message} You can also pick another program.`);
      }
      throw picked === null
        ? notWorking(
            `No rust-analyzer on your PATH can be started: ${error.cause}. Run ${INSTALL} in ${path}, or pick the program if you have it.`,
            INSTALL,
          )
        : notWorking(
            `${picked}, the rust-analyzer you picked, can't be started: ${error.cause}. Pick another program.`,
          );
    },
  );
  if (run.code !== 0) {
    throw notWorking(
      `${program} doesn't work in ${path}. Run ${INSTALL} there, or pick another program.`,
      INSTALL,
      cargoMessage(run.stderr),
    );
  }
  if (!run.stdout.startsWith("rust-analyzer ")) {
    throw notWorking(`${program} isn't rust-analyzer. Pick another program.`);
  }
}

function notWorking(
  message: string,
  command: string | null = null,
  text: string | null = null,
): ServerFailure {
  return new ServerFailure(
    { category: "unavailable", message },
    {
      command,
      asksProgram: true,
      said: text === null ? null : { by: "rust-analyzer", text },
    },
  );
}
