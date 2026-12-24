import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { _electron, type ElectronApplication } from "playwright";
import { onTestFinished } from "vitest";

const LAUNCH_LIMIT_MS = 20_000;
const CLOSE_LIMIT_MS = 2_000;

/** Starts the built app with its data in `dataFolder`, until the test ends. */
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
  onTestFinished(() => endApp(app, program));
  return app;
}

/** Starts the program of `first` once more, and gives the code it ends with. */
export async function runSecondCopy(
  first: ElectronApplication,
  dataFolder: string,
): Promise<number | null> {
  const args = await programArguments(dataFolder);
  const second = spawn(first.process().spawnfile, args, { stdio: "ignore" });
  onTestFinished(() => void second.kill("SIGKILL"));
  const [code] = await once(second, "exit");
  return code;
}

async function programArguments(dataFolder: string): Promise<string[]> {
  const args = [
    join(import.meta.dirname, "../.."),
    `--user-data-dir=${dataFolder}`,
    "--without-focus",
  ];
  if (process.platform === "linux") {
    // Electron's sandbox needs a helper program owned by root on Linux.
    args.push("--no-sandbox");
    if (process.env.DISPLAY === undefined) {
      const display = await openVirtualDisplay();
      onTestFinished(display.close);
      args.push(`--display=${display.name}`);
    }
  }
  return args;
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
