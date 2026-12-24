import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { _electron, type ElectronApplication } from "playwright";
import { onTestFinished } from "vitest";

/** Long enough for a slow machine, and shorter than a test that launches. */
const LAUNCH_LIMIT_MS = 20_000;
const CLOSE_LIMIT_MS = 2_000;

/** Starts the built app with its data in `dataFolder`, until the test ends. */
export async function launchApp(
  dataFolder: string,
): Promise<ElectronApplication> {
  const args = [
    join(import.meta.dirname, "../.."),
    `--user-data-dir=${dataFolder}`,
  ];
  if (process.platform === "linux") {
    // Electron's sandbox needs a helper program owned by root on Linux.
    args.push("--no-sandbox");
    if (process.env.DISPLAY === undefined) {
      const display = await openDisplay();
      onTestFinished(display.close);
      args.push(`--display=${display.name}`);
    }
  }
  const app = await _electron.launch({ args, timeout: LAUNCH_LIMIT_MS });
  const program = app.process();
  onTestFinished(() => endApp(app, program));
  return app;
}

/** Closes the app, and ends its process if it doesn't close by itself. */
export async function endApp(
  app: ElectronApplication,
  program: ChildProcess,
): Promise<void> {
  if (program.exitCode !== null || program.signalCode !== null) return;
  const ended = once(program, "exit");
  const limit = setTimeout(() => program.kill("SIGKILL"), CLOSE_LIMIT_MS);
  app.close().catch(() => {});
  await ended;
  clearTimeout(limit);
}

/** Starts a virtual display, for a machine without a screen. */
async function openDisplay() {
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
