import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  afterEach,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import type { WorkspaceRepository } from "../desktop/trust.ts";
import { type Fixture, makeFixture } from "./support/fixture.ts";
import { REAL_SYSTEM_MS, SYSTEM_WAIT } from "./support/limits.ts";
import { repositoryAt } from "./support/servers.ts";
import { standIn } from "./support/stand-in.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

const INSTALL = "rustup component add rust-analyzer";

let fixture: Fixture;
let bin: string;

/** The app finds the user's PATH once, so each test loads it anew. */
beforeEach(async () => {
  fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
  bin = join(fixture.root, "bin");
  const metadata = {
    packages: [],
    workspace_members: [],
    resolve: { nodes: [] },
  };
  await standIn(join(bin, "cargo"), `echo '${JSON.stringify(metadata)}'`);
  const path = `${bin}:/usr/bin:/bin`;
  // A shell that gives no PATH leaves the user's own programs in reach.
  const shell = await standIn(
    join(fixture.root, "shell"),
    `printf '\\0PATH=%s\\0' '${path}'`,
  );
  vi.stubEnv("SHELL", shell);
  vi.stubEnv("HOME", fixture.root);
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const never = new AbortController().signal;

async function launch(
  picked: string | null,
  {
    repository = repositoryAt(fixture.tool, true),
    versionLimitMs = 10_000,
    signal = never,
  } = {},
) {
  const { launchRustAnalyzer } = await import("../desktop/servers/launch.ts");
  const { problemOf } = await import("../desktop/servers/failures.ts");
  const { asFailure } = await import("../desktop/failure.ts");
  try {
    const launched = await launchRustAnalyzer(
      picked,
      repository,
      versionLimitMs,
      signal,
    );
    onTestFinished(async () => {
      launched.end();
      await launched.ended;
    });
    return launched;
  } catch (error) {
    return problemOf(asFailure(error));
  }
}

const asksProgram = { asksProgram: true, command: null, said: null };

test("without a rust-analyzer the user reads how to install it", async () => {
  expect(await launch(null)).toEqual({
    ...asksProgram,
    message: `No rust-analyzer on your PATH can be started: Error: spawn rust-analyzer ENOENT. Run ${INSTALL} in ${fixture.tool}, or pick the program if you have it.`,
    command: INSTALL,
  });
});

test("rustup's stand-in for a rust-analyzer it lacks is known", async () => {
  const text = "error: Unknown binary 'rust-analyzer' in official toolchain";
  await standIn(join(bin, "rust-analyzer"), `echo "${text}" >&2; exit 1`);
  expect(await launch(null)).toEqual({
    asksProgram: true,
    message: `rust-analyzer doesn't work in ${fixture.tool}. Run ${INSTALL} there, or pick another program.`,
    command: INSTALL,
    said: { by: "rust-analyzer", text },
  });
});

test("a rust-analyzer that fails without a word is a problem too", async () => {
  const picked = await standIn(join(bin, "silent"), "exit 1");
  expect(await launch(picked)).toMatchObject({ command: INSTALL, said: null });
});

test("a rust-analyzer that hangs is ended", async () => {
  const picked = await standIn(join(bin, "hangs"), "exec sleep 60");
  expect(await launch(picked, { versionLimitMs: 200 })).toEqual({
    ...asksProgram,
    message: `${picked} didn't finish within 0.2 s in ${fixture.tool}, so the app ended it. Try again; if it happens again, run it there in a terminal to see why. You can also pick another program.`,
  });
});

test("another program isn't taken for rust-analyzer", async () => {
  const picked = await standIn(join(bin, "other"), "echo another program 1.0");
  expect(await launch(picked)).toEqual({
    ...asksProgram,
    message: `${picked} isn't rust-analyzer. Pick another program.`,
  });
});

test("a picked program that is gone is named", async () => {
  const picked = join(bin, "gone");
  expect(await launch(picked)).toEqual({
    ...asksProgram,
    message: `${picked}, the rust-analyzer you picked, can't be started: Error: spawn ${picked} ENOENT. Pick another program.`,
  });
});

const works = 'echo "$@" >> "$0-ran"; echo rust-analyzer 1; cat > /dev/null';

test("a rust-analyzer that works starts with the app's own settings", async () => {
  const program = await standIn(join(bin, "rust-analyzer"), works);
  expect(await launch(null)).toMatchObject({
    root: fixture.tool,
    loads: true,
    initializationOptions: {
      cargo: { buildScripts: { enable: false }, extraArgs: ["--locked"] },
      procMacro: { enable: false },
      workspace: { symbol: { search: { kind: "all_symbols", limit: 10_000 } } },
    },
  });
  await vi.waitFor(
    async () =>
      expect(await readFile(`${program}-ran`, "utf8")).toBe("--version\n\n"),
    SYSTEM_WAIT,
  );
});

/** Does `then` before the start that asks for trust the nth time. */
function atTrust(nth: number, then: () => void): WorkspaceRepository {
  let asked = 0;
  return {
    ...repositoryAt(fixture.tool, true),
    whileTrusted: async (start) => {
      asked += 1;
      if (asked === nth) then();
      return start();
    },
  };
}

test("a server that is ended before it starts never does", async () => {
  const program = await standIn(join(bin, "rust-analyzer"), works);
  const over = new AbortController();
  const reason = new Error("over");
  const repository = atTrust(3, () => over.abort(reason));
  await expect(launch(null, { repository, signal: over.signal })).rejects.toBe(
    reason,
  );
  expect(await readFile(`${program}-ran`, "utf8")).toBe("--version\n");

  const { launchTy } = await import("../desktop/servers/launch.ts");
  const python = repositoryAt(fixture.shared);
  await expect(launchTy(program, bin, python, over.signal)).rejects.toBe(
    reason,
  );
  expect(await readFile(`${program}-ran`, "utf8")).toBe("--version\n");
});

test("a server whose repository loses its trust never starts", async () => {
  const program = await standIn(join(bin, "rust-analyzer"), works);
  const repository = atTrust(3, () => {
    throw new Error("no trust");
  });
  await expect(launch(null, { repository })).rejects.toThrow("no trust");
  expect(await readFile(`${program}-ran`, "utf8")).toBe("--version\n");
});

test("a mistake of the app's own isn't told as a missing program", async () => {
  const repository = atTrust(2, () => {
    throw new TypeError("no function");
  });
  await expect(launch(null, { repository })).rejects.toThrow("no function");
});
