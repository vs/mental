import { spawn } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import * as fc from "fast-check";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import {
  askShellForPath,
  endPrograms,
  endProgramsOf,
  run,
  userPath,
} from "../desktop/programs.ts";
import { block } from "./support/block.ts";
import { REAL_SYSTEM_MS } from "./support/limits.ts";
import { assertOnDisk } from "./support/on-disk.ts";
import { expectEnded, standIn } from "./support/stand-in.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

vi.mock("node:child_process", { spy: true });

let folder: string;

beforeEach(async () => {
  folder = await realpath(await mkdtemp(join(tmpdir(), "mental-programs-")));
  onTestFinished(() => rm(folder, { recursive: true }));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const sh = (script: string, timeoutMs = 5_000) =>
  run("/bin/sh", ["-c", script], { cwd: folder, timeoutMs });

async function pidsIn(name: string, count: number): Promise<number[]> {
  return vi.waitFor(
    async () => {
      const text = await readFile(join(folder, name), "utf8");
      const pids = text.trim().split("\n").map(Number);
      expect(pids).toHaveLength(count);
      return pids;
    },
    { timeout: 2_000 },
  );
}

test("a program's output and exit code are given", async () => {
  expect(await sh("pwd; echo wrong >&2; exit 3")).toEqual({
    code: 3,
    stdout: `${folder}\n`,
    stderr: "wrong\n",
  });
});

test("a program gets the environment it is given, and no input", async () => {
  const result = await run("/bin/sh", ["-c", 'cat; echo "$ONE"'], {
    cwd: folder,
    timeoutMs: 5_000,
    env: { ONE: "1", PATH: "/usr/bin:/bin" },
  });
  expect(result.stdout).toBe("1\n");
});

test("output is read as one UTF-8 text", async () => {
  const text = "é".repeat(200_001);
  await writeFile(join(folder, "text"), `x${text}`);
  expect((await sh("cat text")).stdout).toBe(`x${text}`);
});

test("a program that hangs is ended with every process it started", async () => {
  const hanging = sh(
    "sleep 60 & echo $! >> pids; (sleep 61 & echo $! >> pids; wait) & echo $$ >> pids; wait",
    500,
  );
  await expect(hanging).rejects.toMatchObject({
    category: "unavailable",
    message: expect.stringMatching(/^\/bin\/sh didn't finish .* 0\.5 s/),
  });
  await expectEnded(...(await pidsIn("pids", 3)));
});

test("no timer is left after a program has ended", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => void vi.useRealTimers());
  await sh("true");
  expect(vi.getTimerCount()).toBe(0);
});

test("a program isn't ended for time in which the app was blocked", async () => {
  const running = sh("sleep 0.5; echo done", 1_500);
  await pause(200);
  block(2_000);
  expect((await running).stdout).toBe("done\n");
});

test("a program that writes more than its limit is ended", async () => {
  const write = (bytes: number) =>
    run("/bin/sh", ["-c", `printf %${bytes - 1}s; printf . >&2; ${after}`], {
      cwd: folder,
      timeoutMs: 5_000,
      largestBytes: 1_000,
    });
  let after = "";
  for (const bytes of [999, 1_000]) {
    expect((await write(bytes)).stdout).toHaveLength(bytes - 1);
  }
  after = "sleep 60";
  await expect(write(1_001)).rejects.toMatchObject({
    category: "unavailable",
    message: `/bin/sh wrote more than 0.001 MB in ${folder}, so the app ended it. Try again; if it happens again, run it there in a terminal to see why.`,
  });
});

test("what a program leaves running ends with it", async () => {
  const { code, stdout } = await sh("sleep 60 & echo $!");
  expect(code).toBe(0);
  await expectEnded(Number(stdout));
});

/** Starts a process in a group of its own, which keeps its output open. */
const leavesAProcess = `
  const { spawn } = require("node:child_process");
  const stdio = ["ignore", "inherit", "ignore"];
  const left = spawn("sleep", ["60"], { detached: true, stdio });
  require("node:fs").writeFileSync("left", String(left.pid));
  left.unref();`;

test("a process out of reach that holds the output can't outlast the limit", async () => {
  const held = run(process.execPath, ["-e", leavesAProcess], {
    cwd: folder,
    timeoutMs: 700,
  });
  await expect(held).rejects.toMatchObject({ category: "unavailable" });
  const [left] = await pidsIn("left", 1);
  process.kill(left as number, "SIGKILL");
});

const reason = new Error("not wanted any more");
const canceled = ([program = "", ...args]: string[], signal: AbortSignal) =>
  run(program, args, { cwd: folder, timeoutMs: 10_000, signal });

describe("a program that is canceled", () => {
  test("ends with what it started, whatever that ignores", async () => {
    const wanted = new AbortController();
    const ignores = "trap '' HUP INT TERM; echo $$ >> pids; sleep 60";
    const script = `(${ignores}) & trap '' TERM; echo $$ >> pids; wait`;
    const running = canceled(["/bin/sh", "-c", script], wanted.signal);
    const ended = expect(running).rejects.toBe(reason);
    const pids = await pidsIn("pids", 2);
    wanted.abort(reason);
    await ended;
    await expectEnded(...pids);
  });

  test("leaves no timer", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    const wanted = new AbortController();
    const running = canceled(["/bin/sleep", "60"], wanted.signal);
    const ended = expect(running).rejects.toBe(reason);
    wanted.abort(reason);
    await ended;
    expect(vi.getTimerCount()).toBe(0);
  });

  test("in the moment it starts ends too", async () => {
    const running = canceled(["/bin/sleep", "60"], AbortSignal.abort(reason));
    await expect(running).rejects.toBe(reason);
  });
});

describe("a canceled program", () => {
  test("isn't waited for if a process out of reach holds its output", async () => {
    const wanted = new AbortController();
    const running = canceled(
      [process.execPath, "-e", leavesAProcess],
      wanted.signal,
    );
    const ended = expect(running).rejects.toBe(reason);
    const [left] = await pidsIn("left", 1);
    wanted.abort(reason);
    await ended;
    expect(() => process.kill(left as number, 0)).not.toThrow();
    process.kill(left as number, "SIGKILL");
  });

  test("keeps its result if it had ended by itself", async () => {
    const wanted = new AbortController();
    const running = canceled(
      ["/bin/sh", "-c", "sleep 0.2; exit 3"],
      wanted.signal,
    );
    const [started] = vi.mocked(spawn).mock.results;
    started?.value.once("exit", () => wanted.abort(reason));
    expect(await running).toMatchObject({ code: 3 });
  });
});

test("a program ended by a signal names it", async () => {
  await expect(sh("kill -TERM $$")).rejects.toMatchObject({
    category: "unavailable",
    message: expect.stringContaining("SIGTERM"),
  });
});

test.each([
  ["is missing", async () => "no-such-program"],
  [
    "can't be run",
    async () => {
      const path = await standIn(join(folder, "locked"), "");
      await chmod(path, 0o600);
      return path;
    },
  ],
])("a program that %s is named", async (_, make) => {
  const program = await make();
  const failure = { category: "unavailable" };
  const started = run(program, [], { cwd: folder, timeoutMs: 5_000 });
  await expect(started).rejects.toMatchObject({
    ...failure,
    message: expect.stringContaining(program),
  });
});

test.each(["gone", "a-file"])(
  "a folder that is no folder (%s) isn't taken for a missing program",
  async (name) => {
    await writeFile(join(folder, "a-file"), "");
    const cwd = join(folder, name);
    await expect(
      run("/bin/sh", ["-c", ":"], { cwd, timeoutMs: 5_000 }),
    ).rejects.toMatchObject({
      category: "not-found",
      message: expect.stringContaining(cwd),
    });
  },
);

test("a folder that can't be entered isn't taken for a missing program", async () => {
  const cwd = join(folder, "locked");
  await mkdir(cwd, { mode: 0 });
  const started = run("/bin/sh", ["-c", ":"], { cwd, timeoutMs: 5_000 });
  await expect(started.finally(() => chmod(cwd, 0o700))).rejects.toMatchObject({
    category: "unavailable",
    message: `/bin/sh can't be started in ${cwd}: Error: EACCES: permission denied, access '${cwd}/.'. Make it and every folder around it one you can open, then try again.`,
  });
});

test.each([
  [
    "of the app",
    () => join(folder, "ty"),
    "Install the app again, or run pnpm install in its app folder if you run it from its source.",
  ],
  [
    "on the PATH",
    () => "no-such-program",
    "Install it, or correct the PATH your login shell sets, then restart the app.",
  ],
])("a missing program %s says how to get it", async (_, program, fix) => {
  const started = run(program(), [], { cwd: folder, timeoutMs: 5_000 });
  await expect(started).rejects.toMatchObject({
    message: `${program()} can't be started: Error: spawn ${program()} ENOENT. ${fix}`,
  });
});

test("quitting ends every program that runs", async () => {
  const programs = [1, 2].map(() =>
    sh("sleep 60 & echo $! >> pids; echo $$ >> pids; wait", 10_000),
  );
  const ended = Promise.allSettled(programs);
  const pids = await pidsIn("pids", 4);
  endPrograms();
  await expectEnded(...pids);
  for (const { status } of await ended) expect(status).toBe("rejected");
  expect(() => endPrograms()).not.toThrow();
});

test("a program ends even in the moment it starts", async () => {
  const started = sh("sleep 60");
  endPrograms();
  await expect(started).rejects.toMatchObject({
    message: expect.stringContaining("SIGKILL"),
  });
});

test("the programs of one repository end without those of another", async () => {
  const start = (repository: string) =>
    run("/bin/sh", ["-c", `echo $$ > ${repository}; sleep 60`], {
      cwd: folder,
      timeoutMs: 10_000,
      repository,
    });
  const ended = Promise.allSettled([start("one"), start("other")]);
  const [one] = await pidsIn("one", 1);
  const [other] = await pidsIn("other", 1);
  endProgramsOf("one");
  await expectEnded(one as number);
  expect(() => process.kill(other as number, 0)).not.toThrow();
  endProgramsOf("other");
  await expectEnded(other as number);
  await ended;
});

const fallback = ["/opt/homebrew/bin", "/usr/local/bin"].concat(
  [".local/bin", ".cargo/bin"].map((path) => join(homedir(), path)),
);

/** Runs its last argument, as a shell does with `-c`. */
const asShell =
  'for last; do :; done; PATH="/from/shell:/usr/bin"; export PATH';

test.each([
  ["prints the PATH", `${asShell}; eval "$last"`],
  [
    "prints other text around it",
    `${asShell}; echo "PATH=/wrong"; eval "$last"; echo "PATH=/late"`,
  ],
  [
    "holds a value that looks like a PATH",
    `${asShell}; A="1\nPATH=/wrong"; export A; eval "$last"`,
  ],
  ["holds relative folders", `${asShell}; PATH=".::$PATH:bin"; eval "$last"`],
])("the PATH comes from a login shell that %s", async (_, body) => {
  vi.stubEnv("SHELL", await standIn(join(folder, "shell"), body));
  expect(await askShellForPath()).toBe("/from/shell:/usr/bin");
});

test.each([
  ["hangs", "sleep 60"],
  ["fails", "echo broken >&2; exit 1"],
  ["prints a PATH, then fails", `${asShell}; eval "$last"; exit 1`],
  ["prints no PATH", "echo hello"],
])("a login shell that %s gives the usual folders", async (_, body) => {
  vi.stubEnv("SHELL", await standIn(join(folder, "shell"), body));
  vi.stubEnv("PATH", "/inherited:.:/usr/bin:/bin");
  expect((await askShellForPath(300)).split(":")).toEqual([
    "/inherited",
    "/usr/bin",
    "/bin",
    ...fallback,
  ]);
});

test("whatever a login shell prints, only full paths are searched", async () => {
  const shell = await standIn(join(folder, "shell"), `cat '${folder}/printed'`);
  vi.stubEnv("SHELL", shell);
  const place = fc.oneof(
    fc.string({ unit: "binary" }),
    fc.constantFrom("", ".", "bin", "../bin", "/usr/bin", " /bin", "~/bin"),
  );
  const path = fc.array(place).map((places) => `PATH=${places.join(":")}`);
  const variables = fc.array(fc.oneof(path, fc.string({ unit: "binary" })));
  const printed = variables.map((each) => ["", ...each, ""].join("\0"));
  await assertOnDisk(
    fc.asyncProperty(
      fc.oneof(fc.string({ unit: "binary" }), printed),
      async (text) => {
        await writeFile(join(folder, "printed"), text);
        const found = await askShellForPath();
        for (const each of found === "" ? [] : found.split(":")) {
          expect(each).toMatch(/^\//);
        }
      },
    ),
    { numRuns: 30 },
  );
});

test("with no login shell named, zsh is asked", async () => {
  vi.stubEnv("SHELL", undefined);
  vi.mocked(spawn).mockImplementationOnce(() => {
    throw new Error("not started in tests");
  });
  await askShellForPath();
  expect(vi.mocked(spawn).mock.lastCall?.[0]).toBe("/bin/zsh");
});

test.each([
  ["/bin/bash", ".bash_profile"],
  ["/bin/sh", ".profile"],
])("%s is asked as a login shell", async (shell, profile) => {
  vi.stubEnv("SHELL", shell);
  vi.stubEnv("HOME", folder);
  await writeFile(
    join(folder, profile),
    'echo "welcome"; export PATH="/from/profile with space:/usr/bin"\n',
  );
  expect(await askShellForPath()).toBe("/from/profile with space:/usr/bin");
});

test("the login shell is asked once", async () => {
  const body = `echo asked >> "${folder}/asked"; ${asShell}; eval "$last"`;
  vi.stubEnv("SHELL", await standIn(join(folder, "shell"), body));
  expect(await Promise.all([userPath(), userPath()])).toEqual([
    "/from/shell:/usr/bin",
    "/from/shell:/usr/bin",
  ]);
  await userPath();
  expect(await readFile(join(folder, "asked"), "utf8")).toBe("asked\n");
});
