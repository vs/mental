import assert from "node:assert/strict";
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdir, readdir, rm, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { Readable } from "node:stream";
import { finished } from "node:stream/promises";
import { setTimeout as wait } from "node:timers/promises";
import { promisify } from "node:util";
import { _electron, type ElectronApplication } from "playwright";
import { expect, onTestFinished } from "vitest";
import { ENDED_ITSELF } from "../../desktop/quit.ts";

export const LAUNCH_LIMIT_MS = 20_000;
/** With the whole suite running, a healthy app took up to 8 s to quit. */
const QUIT_LIMIT_MS = 20_000;
const SAMPLE_LIMIT_MS = 10_000;
const KEPT_REPORTS = 5;

/** The app's process, with what a failed test tells about it. */
interface Started {
  program: ChildProcess;
  dataFolder: string;
  /** What it has written to stderr since `follow`. */
  errors(): string;
}

/** The programs whose end a test has already judged. */
const settled = new WeakSet<ChildProcess>();

/**
 * Starts the built app with its data in `dataFolder`, until the test ends. The
 * app is this checkout's unless `folder` holds another. Playwright counts no
 * window whose page never answers, so a test of one gives its own `hasWindow`.
 * Playwright's quit can interrupt any script of the app, and Electron 45
 * crashes on one that comes while it constructs a window, so a test gets the
 * app once its first window is there.
 */
export async function launchApp(
  dataFolder: string,
  {
    folder,
    hasWindow = (app) => app.firstWindow({ timeout: LAUNCH_LIMIT_MS }),
  }: {
    folder?: string;
    hasWindow?: (app: ElectronApplication) => Promise<unknown>;
  } = {},
): Promise<ElectronApplication> {
  const args = await programArguments(dataFolder, folder);
  let started: Started | undefined;
  try {
    const app = await _electron.launch({
      args,
      // The app asks the login shell for its PATH: a test leaves the user's alone.
      env: { ...process.env, SHELL: "/usr/bin/false" },
      timeout: LAUNCH_LIMIT_MS,
    });
    const running = follow(app.process(), dataFolder);
    started = running;
    onTestFinished(
      () => endApp(app, running),
      QUIT_LIMIT_MS + SAMPLE_LIMIT_MS + 5_000,
    );
    await hasWindow(app);
    return app;
  } catch (error) {
    const traces = await tracesOf(dataFolder, started?.errors());
    throw new Error(`The app didn't start. ${traces}\n${error}`);
  }
}

/** Gathers what the program writes to stderr from now on. */
export function follow(program: ChildProcess, dataFolder: string): Started {
  let errors = "";
  program.stderr?.on("data", (chunk) => {
    errors += chunk;
  });
  return { program, dataFolder, errors: () => errors };
}

/**
 * Starts an app that ends by itself with this code, and gives what it wrote to
 * stderr.
 */
export async function runToEnd(
  dataFolder: string,
  expected: number,
  app?: string,
  limitMs = QUIT_LIMIT_MS,
): Promise<string> {
  const args = await programArguments(dataFolder, app);
  const electron: string = createRequire(import.meta.url)("electron");
  const program = spawn(electron, args, {
    stdio: ["ignore", "ignore", "pipe"],
  });
  onTestFinished(() => void program.kill("SIGKILL"));
  const started = follow(program, dataFolder);
  await close({ close: async () => {} }, started, limitMs);
  await lastErrors(program);
  if (program.exitCode !== expected) {
    throw await endedOtherwise(started, `code ${expected}`);
  }
  return started.errors();
}

/** Waits for all that an ended app wrote to stderr. */
async function lastErrors({ stderr }: ChildProcess): Promise<void> {
  // A helper of the app that lives longer holds stderr open.
  await Promise.race([finished(stderr as Readable), wait(1_000)]);
}

async function endedOtherwise(
  { program, dataFolder, errors }: Started,
  expected: string,
): Promise<Error> {
  await lastErrors(program);
  const how = program.signalCode ?? `code ${program.exitCode}`;
  const traces = await tracesOf(dataFolder, errors());
  return new Error(
    `The app ended with ${how} instead of ${expected}. ${traces}`,
  );
}

/** What an app left behind that says why it ended or didn't start. */
async function tracesOf(dataFolder: string, errors = ""): Promise<string> {
  const reports = await keepReports(join(dataFolder, "Crashpad"));
  const report = reports.length
    ? `Its crash report is kept as ${reports.join(", ")}.`
    : "It left no crash report.";
  return errors ? `${report} It wrote to stderr:\n${errors}` : report;
}

/** Copies the crash reports out of a folder that the test deletes. */
async function keepReports(folder: string): Promise<string[]> {
  const files = await readdir(folder, { recursive: true }).catch(() => []);
  const reports = files.filter((name) => name.endsWith(".dmp"));
  if (reports.length === 0) return [];
  const kept = await keptFolder();
  const copies: string[] = [];
  for (const file of reports) {
    const copy = join(kept, basename(file));
    await copyFile(join(folder, file), copy);
    copies.push(copy);
  }
  await keepNewest(kept);
  return copies;
}

/** Keeps what the program's threads do now, which only macOS can tell. */
async function sampleOf({ pid }: ChildProcess): Promise<string> {
  if (process.platform !== "darwin") return "";
  try {
    const file = join(await keptFolder(), `sample-${pid}-${Date.now()}.txt`);
    const args = [String(pid), "1", "-file", file];
    await promisify(execFile)("/usr/bin/sample", args, {
      timeout: SAMPLE_LIMIT_MS,
    });
    await keepNewest(dirname(file));
    return `What it did then is kept as ${file}. `;
  } catch (error) {
    return `What it did then is unknown: ${error}. `;
  }
}

async function keptFolder(): Promise<string> {
  const kept = join(tmpdir(), "mental-crash-reports");
  await mkdir(kept, { recursive: true });
  return kept;
}

async function keepNewest(folder: string): Promise<void> {
  const files = (await readdir(folder)).map((name) => join(folder, name));
  const dated = await Promise.all(
    files.map(async (file) => ({ file, at: (await stat(file)).mtimeMs })),
  );
  dated.sort((one, other) => other.at - one.at);
  for (const { file } of dated.slice(KEPT_REPORTS)) await rm(file);
}

/**
 * On macOS a test shows nothing on the screen someone works at. On Linux the app
 * gets a display of its own, so there it starts as it does for a user.
 */
async function programArguments(
  dataFolder: string,
  app = join(import.meta.dirname, "../.."),
): Promise<string[]> {
  const args = [
    "--require",
    join(import.meta.dirname, "without-dialogs.ts"),
    app,
    `--user-data-dir=${dataFolder}`,
  ];
  if (process.platform === "darwin") {
    assert(
      process.env.ELECTRON_OVERRIDE_DIST_PATH,
      "Start Electron with the desktop project's global setup, which makes the copy that stays out of the Dock.",
    );
    args.push("--windowless");
    // After a killed app, macOS offers to open its windows again in a dialog.
    args.push("-ApplePersistenceIgnoreState", "YES");
  }
  if (process.platform === "linux") {
    // Electron's sandbox needs a helper program owned by root on Linux.
    args.push("--no-sandbox");
    const display = await openVirtualDisplay();
    onTestFinished(display.close);
    args.push("--ozone-platform=x11", `--display=${display.name}`);
  }
  return args;
}

/**
 * Closes the app, and kills its process if it doesn't quit in time. Fails if the
 * app ended in any other way than by quitting, and only once for a kill. On a
 * busy machine the disk can answer too late, so that the app ends its own
 * process: that only shows in the test's output.
 */
export async function endApp(
  app: Pick<ElectronApplication, "close">,
  started: Started,
  limitMs = QUIT_LIMIT_MS,
): Promise<void> {
  const { program } = started;
  if (settled.has(program)) return;
  await close(app, started, limitMs);
  if (program.exitCode === 0) return;
  if (!(await endedItself(started))) {
    throw await endedOtherwise(started, "quitting");
  }
  settled.add(program);
  // Vitest hides what a passing test writes to the console from an agent.
  process.stderr.write(
    `In "${expect.getState().currentTestName}", an app that was told to quit ended its own process:\n${started.errors()}`,
  );
}

/** Says whether the app itself sent the SIGKILL that ended it. */
async function endedItself({ program, errors }: Started): Promise<boolean> {
  await lastErrors(program);
  return program.signalCode === "SIGKILL" && errors().includes(ENDED_ITSELF);
}

/**
 * Closes an app that waits for a disk that never answers, which has to end its
 * own process with SIGKILL.
 */
export async function endStuckApp(
  app: Pick<ElectronApplication, "close">,
  started: Started,
  limitMs: number,
): Promise<void> {
  await close(app, started, limitMs);
  if (!(await endedItself(started))) {
    throw await endedOtherwise(started, "its own SIGKILL");
  }
  settled.add(started.program);
}

/** Ends an app as a crash does, which leaves it no time for its own end. */
export async function killApp(app: ElectronApplication): Promise<void> {
  const program = app.process();
  settled.add(program);
  const ended = once(program, "exit");
  program.kill("SIGKILL");
  await ended;
}

async function close(
  app: Pick<ElectronApplication, "close">,
  started: Started,
  limitMs: number,
): Promise<void> {
  const { program } = started;
  if (program.exitCode !== null || program.signalCode !== null) return;
  let refusal = "";
  const ended = once(program, "exit");
  let stack = Promise.resolve("");
  const limit = setTimeout(async () => {
    settled.add(program);
    stack = sampleOf(program);
    await stack;
    program.kill("SIGKILL");
  }, limitMs);
  app.close().catch((error: unknown) => {
    refusal = `Closing it failed with ${error}\n`;
  });
  await ended;
  clearTimeout(limit);
  if (settled.has(program)) {
    await lastErrors(program);
    const traces = await tracesOf(started.dataFolder, started.errors());
    throw new Error(
      `${refusal}The app didn't quit within ${limitMs} ms and was killed. Find what keeps it from quitting. ${await stack}${traces}`,
    );
  }
}

async function openVirtualDisplay() {
  const server = spawn("Xvfb", ["-displayfd", "3", "-nolisten", "tcp"], {
    stdio: ["ignore", "ignore", "inherit", "pipe"],
  });
  const numbers = server.stdio[3] as Readable;
  const [number] = await Promise.race([
    once(numbers, "data"),
    once(server, "exit").then(([code]) => {
      throw new Error(`Xvfb stopped with ${code}. Run it to see why.`);
    }),
  ]);
  return { name: `:${String(number).trim()}`, close: () => void server.kill() };
}

export async function endBySignal(app: ElectronApplication) {
  const closed = app.waitForEvent("close");
  app.process().kill("SIGTERM");
  await closed;
}

export async function closeLastWindow(app: ElectronApplication) {
  const closed = app.waitForEvent("close");
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]?.close(),
  );
  await closed;
}
