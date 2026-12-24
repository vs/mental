import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { text } from "node:stream/consumers";
import { _electron, type ElectronApplication } from "playwright";
import { onTestFinished } from "vitest";

const LAUNCH_LIMIT_MS = 20_000;
/** With the whole suite running, a healthy app took up to 8 s to quit. */
const QUIT_LIMIT_MS = 20_000;

/** The programs that didn't quit in time, which has failed their tests. */
const killed = new WeakSet<ChildProcess>();

/**
 * Starts the built app with its data in `dataFolder`, until the test ends.
 * Playwright's quit can interrupt any script of the app, and Electron 45
 * crashes on one that comes while it constructs a window, so a test gets the
 * app once its first window is there.
 */
export async function launchApp(
  dataFolder: string,
): Promise<ElectronApplication> {
  const args = await programArguments(dataFolder);
  const app = await _electron.launch({
    args,
    // The app asks the login shell for its PATH: a test leaves the user's alone.
    env: { ...process.env, SHELL: "/usr/bin/false" },
    timeout: LAUNCH_LIMIT_MS,
  });
  const program = app.process();
  onTestFinished(() => endApp(app, program), QUIT_LIMIT_MS + 5_000);
  await app.firstWindow({ timeout: LAUNCH_LIMIT_MS });
  return app;
}

/** Starts an app that ends by itself, and gives its code and what it printed. */
export async function runToEnd(
  dataFolder: string,
  app?: string,
): Promise<{ code: number | null; errors: string }> {
  const args = await programArguments(dataFolder, app);
  const electron: string = createRequire(import.meta.url)("electron");
  const program = spawn(electron, args, {
    stdio: ["ignore", "ignore", "pipe"],
  });
  onTestFinished(() => void program.kill("SIGKILL"));
  const [errors, [code]] = await Promise.all([
    text(program.stderr),
    once(program, "exit"),
  ]);
  return { code, errors };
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
 * app ended in any other way than by quitting, and only once for a kill.
 */
export async function endApp(
  app: Pick<ElectronApplication, "close">,
  program: ChildProcess,
  limitMs = QUIT_LIMIT_MS,
): Promise<void> {
  if (killed.has(program)) return;
  let refusal = "";
  if (program.exitCode === null && program.signalCode === null) {
    const ended = once(program, "exit");
    const limit = setTimeout(() => {
      killed.add(program);
      program.kill("SIGKILL");
    }, limitMs);
    app.close().catch((error: unknown) => {
      refusal = ` Closing it failed with ${error}`;
    });
    await ended;
    clearTimeout(limit);
  }
  if (killed.has(program)) {
    throw new Error(
      `The app didn't quit within ${limitMs} ms and was killed. Find what keeps it from quitting.${refusal}`,
    );
  }
  if (program.exitCode === 0) return;
  const how = program.signalCode ?? `code ${program.exitCode}`;
  throw new Error(`The app ended with ${how} instead of quitting.${refusal}`);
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
