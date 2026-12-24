import { spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { _electron, type ElectronApplication } from "playwright";

/** Starts the built app with its data in `dataFolder`. */
export async function launchApp(
  dataFolder: string,
): Promise<ElectronApplication> {
  const args = [
    join(import.meta.dirname, "../.."),
    `--user-data-dir=${dataFolder}`,
  ];
  if (process.platform !== "linux") return _electron.launch({ args });
  // Electron's sandbox needs a helper program owned by root on Linux.
  args.push("--no-sandbox");
  if (process.env.DISPLAY !== undefined) return _electron.launch({ args });
  const display = await openDisplay();
  args.push(`--display=${display.name}`);
  try {
    const app = await _electron.launch({ args });
    app.on("close", display.close);
    return app;
  } catch (error) {
    display.close();
    throw error;
  }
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
  return { name: `:${String(number).trim()}`, close: () => server.kill() };
}
