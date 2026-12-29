import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { copyWithoutDock } from "../../scripts/electron-bundle.ts";

const app = join(import.meta.dirname, "../..");

/**
 * Builds what `pnpm start` runs, so no test starts an older build. macOS puts
 * an app in the Dock, and may activate it, before the app's own code runs, so
 * there the tests start a copy that has no place in it, removed after them.
 */
export default function prepare(): (() => void) | undefined {
  build();
  if (process.platform !== "darwin") return;
  const folder = join(app, "dist/electron-for-tests");
  const remove = () => rmSync(folder, { recursive: true, force: true });
  remove();
  mkdirSync(folder, { recursive: true });
  copyForTests(join(app, "node_modules/electron/dist/Electron.app"), folder);
  // The `electron` package starts the one in this folder instead of its own.
  process.env.ELECTRON_OVERRIDE_DIST_PATH = folder;
  return remove;
}

export function copyForTests(bundle: string, folder: string): void {
  if (!existsSync(bundle)) {
    throw new Error(
      `There is no Electron at ${bundle}. Run \`pnpm run postinstall\` in app/, then the tests again.`,
    );
  }
  copyWithoutDock(bundle, join(folder, "Electron.app"));
}

function build(): void {
  execFileSync("pnpm", ["build"], {
    cwd: app,
    env: { ...process.env, NODE_ENV: "production" },
    stdio: ["ignore", "ignore", "inherit"],
    timeout: 60_000,
  });
}
