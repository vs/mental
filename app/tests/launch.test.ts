import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { setImmediate } from "node:timers/promises";
import { _electron, type ElectronApplication } from "playwright";
import {
  afterEach,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { ENDED_ITSELF } from "../desktop/quit.ts";
import { type Fixture, makeFixture } from "./support/fixture.ts";
import {
  endApp,
  endStuckApp,
  follow,
  launchApp,
  runToEnd,
} from "./support/launch.ts";
import { REAL_SYSTEM_MS } from "./support/limits.ts";
import { standIn } from "./support/stand-in.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

let fixture: Fixture;
let dataFolder: string;

beforeEach(async () => {
  fixture = await makeFixture();
  dataFolder = join(fixture.root, "data");
  vi.stubEnv("TMPDIR", fixture.root);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await fixture.remove();
});

/** A program that has run `script`, and lasts until it's told to end. */
async function started(script = "") {
  const lasting = `${script}; setInterval(() => {}, 1_000); console.log("ready");`;
  const program = spawn(process.execPath, ["-e", lasting]);
  onTestFinished(() => void program.kill("SIGKILL"));
  const app = follow(program, dataFolder);
  await once(program.stdout, "data");
  return app;
}

/** An app whose `close` does this to its program. */
const closing = (close: () => unknown) => ({ close: async () => void close() });

test.each([
  ["a code that isn't 0", "SIGUSR2", "code 3"],
  ["a signal", "SIGTERM", "SIGTERM"],
  ["a SIGKILL from elsewhere", "SIGKILL", "SIGKILL"],
] as const)(
  "an app that ends with %s fails its test",
  async (_, signal, named) => {
    const script = `console.error("a reason");
      process.on("SIGUSR2", () => process.exit(3))`;
    const quitting = await started(script);
    const app = closing(() => quitting.program.kill(signal));
    const why = `The app ended with ${named} instead of quitting. It left no crash report. It wrote to stderr:\na reason\n`;
    await expect(endApp(app, quitting)).rejects.toThrow(why);

    const gone = await started(script);
    gone.program.kill(signal);
    await once(gone.program, "exit");
    await expect(endApp(app, gone)).rejects.toThrow(why);
  },
);

/** Leaves a crash report where Electron's crash handler does. */
async function leaveReport(name: string, text: string): Promise<void> {
  const folder = join(dataFolder, "Crashpad/pending");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, name), text);
}

const kept = () => join(fixture.root, "mental-crash-reports");

test("a crash report outlives the app's data folder", async () => {
  await leaveReport("one.dmp", "where it crashed");
  await leaveReport("settings.dat", "");
  const crashed = await started();
  const app = closing(() => crashed.program.kill("SIGTERM"));
  await expect(endApp(app, crashed)).rejects.toThrow(
    `Its crash report is kept as ${join(kept(), "one.dmp")}.`,
  );
  await rm(dataFolder, { recursive: true });
  expect(await readdir(kept())).toEqual(["one.dmp"]);
  expect(await readFile(join(kept(), "one.dmp"), "utf8")).toBe(
    "where it crashed",
  );
});

test("the test's folder goes while a helper of an ended app still writes in it", async () => {
  const { root, remove } = await makeFixture();
  const writing = `const { writeFileSync } = require("node:fs");
    const end = Date.now() + 500;
    let count = 0;
    const write = () => {
      try {
        writeFileSync(${JSON.stringify(root)} + "/" + count++, "");
      } catch {}
    };
    write();
    console.log("ready");
    while (Date.now() < end) write();`;
  const helper = spawn(process.execPath, ["-e", writing]);
  onTestFinished(() => void helper.kill("SIGKILL"));
  await once(helper.stdout, "data");
  await remove();
  expect(existsSync(root)).toBe(false);
});

test("only the five newest crash reports are kept", async () => {
  for (const name of ["f", "e", "d", "c", "b", "a"]) {
    await leaveReport(`${name}.dmp`, "");
    const crashed = await started();
    crashed.program.kill("SIGTERM");
    await once(crashed.program, "exit");
    await expect(
      endApp(
        closing(() => {}),
        crashed,
      ),
    ).rejects.toThrow(`${name}.dmp`);
    await rm(dataFolder, { recursive: true });
  }
  expect((await readdir(kept())).sort()).toEqual(
    ["a", "b", "c", "d", "e"].map((name) => `${name}.dmp`),
  );
});

test("an app that quits by itself is fine", async () => {
  const quitting = await started(
    'process.on("SIGUSR2", () => process.exit(0))',
  );
  const app = closing(() => quitting.program.kill("SIGUSR2"));
  await endApp(app, quitting);
  await endApp(app, quitting);
});

test("an app that doesn't quit in time is killed and fails its test once", async () => {
  const hanging = await started('console.error("still here")');
  const app = closing(() => {});
  const error = await endApp(app, hanging, 100).catch((error) => error);
  expect(error.message).toMatch(/didn't quit within 100 ms.*still here/s);
  if (process.platform === "darwin") {
    const [stack] = await readdir(kept());
    expect(error.message).toContain(`kept as ${join(kept(), String(stack))}.`);
    expect(await readFile(join(kept(), String(stack)), "utf8")).toContain(
      "Call graph",
    );
  }
  expect(hanging.program.signalCode).toBe("SIGKILL");
  await endApp(app, hanging);
});

/** An app that says that it ends its own process, and does so on SIGUSR2. */
const endingItself = () =>
  started(`process.on("SIGUSR2", () => {
    console.error(${JSON.stringify(`${ENDED_ITSELF}, for a reason.`)});
    process.kill(process.pid, "SIGKILL");
  })`);

test("an app that says why it ends its own process passes, and the output shows it", async () => {
  const shown = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  onTestFinished(() => shown.mockRestore());
  const busy = await endingItself();
  const app = closing(() => busy.program.kill("SIGUSR2"));
  await endApp(app, busy);
  await endApp(app, busy);
  expect(shown).toHaveBeenCalledExactlyOnceWith(
    `In "an app that says why it ends its own process passes, and the output shows it", an app that was told to quit ended its own process:\n${ENDED_ITSELF}, for a reason.\n`,
  );
});

test("an app that says it ends its own process and ends otherwise fails its test", async () => {
  const other = await started(`process.on("SIGUSR2", () => {
    console.error(${JSON.stringify(ENDED_ITSELF)});
    process.exit(3);
  })`);
  const app = closing(() => other.program.kill("SIGUSR2"));
  await expect(endApp(app, other)).rejects.toThrow("code 3 instead of");
});

test("an app whose disk never answers passes only if it says so", async () => {
  const stuck = await endingItself();
  await endStuckApp(
    closing(() => stuck.program.kill("SIGUSR2")),
    stuck,
    20_000,
  );
  await endApp(
    closing(() => {}),
    stuck,
  );
  const killed = await started();
  await expect(
    endStuckApp(
      closing(() => killed.program.kill("SIGKILL")),
      killed,
      20_000,
    ),
  ).rejects.toThrow("The app ended with SIGKILL instead of its own SIGKILL.");
  const quitting = await started(
    'process.on("SIGUSR2", () => process.exit(0))',
  );
  const app = closing(() => quitting.program.kill("SIGUSR2"));
  await expect(endStuckApp(app, quitting, 20_000)).rejects.toThrow(
    "The app ended with code 0 instead of its own SIGKILL.",
  );
  const hanging = await started();
  await expect(
    endStuckApp(
      closing(() => {}),
      hanging,
      100,
    ),
  ).rejects.toThrow("didn't quit within 100 ms");
});

test("an app that can't be told to quit fails its test with the reason", async () => {
  const hanging = await started();
  const app = closing(() => {
    throw new Error("The connection is gone.");
  });
  await expect(endApp(app, hanging, 100)).rejects.toThrow(
    "Closing it failed with Error: The connection is gone.",
  );
});

/** Puts a script in Electron's place. */
async function electronRuns(script: string): Promise<void> {
  vi.stubEnv("ELECTRON_OVERRIDE_DIST_PATH", join(fixture.root, "electron"));
  const require = createRequire(import.meta.url);
  delete require.cache[require.resolve("electron")];
  await standIn(require("electron"), script);
}

test("an app that starts to its end says what it wrote", async () => {
  await electronRuns("echo a warning >&2; exit 3");
  expect(await runToEnd(dataFolder, 3)).toBe("a warning\n");
});

test("an app that starts to another end than expected says how it ended", async () => {
  await leaveReport("one.dmp", "");
  await electronRuns("echo a reason >&2; kill -TERM $$");
  await expect(runToEnd(dataFolder, 0)).rejects.toThrow(
    `The app ended with SIGTERM instead of code 0. Its crash report is kept as ${join(kept(), "one.dmp")}. It wrote to stderr:\na reason\n`,
  );
});

test("an app that never comes to its end is killed and fails its test", async () => {
  const written = join(fixture.root, "written");
  await electronRuns(`echo still here >&2; : > '${written}'; exec sleep 60`);
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  onTestFinished(() => void vi.useRealTimers());
  const failed = expect(
    runToEnd(dataFolder, 0, undefined, 100),
  ).rejects.toThrow(/didn't quit within 100 ms.*still here/s);
  while (!existsSync(written)) await setImmediate();
  vi.advanceTimersByTime(100);
  await failed;
});

test("an app that doesn't start says why", async () => {
  await leaveReport("one.dmp", "");
  // The error of a real launch lists the app's stderr and how it ended.
  const launch = vi.spyOn(_electron, "launch");
  onTestFinished(() => launch.mockRestore());
  launch.mockRejectedValue(new Error("ended with SIGTERM"));
  await expect(launchApp(dataFolder)).rejects.toThrow(
    `The app didn't start. Its crash report is kept as ${join(kept(), "one.dmp")}.\nError: ended with SIGTERM`,
  );
});

test("an app that opens no window says what it wrote", async () => {
  const { program } = await started(`
    process.on("SIGUSR2", () => process.exit(0));
    process.on("SIGHUP", () => console.error("a reason"))`);
  const app = {
    process: () => program,
    close: async () => void program.kill("SIGUSR2"),
    async firstWindow() {
      const written = once(program.stderr as Readable, "data");
      program.kill("SIGHUP");
      await written;
      throw new Error("no window");
    },
  };
  const launch = vi.spyOn(_electron, "launch");
  onTestFinished(() => launch.mockRestore());
  launch.mockResolvedValue(app as unknown as ElectronApplication);
  await expect(launchApp(dataFolder)).rejects.toThrow(
    "The app didn't start. It left no crash report. It wrote to stderr:\na reason\n\nError: no window",
  );
});
