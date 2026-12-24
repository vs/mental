import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { brandBundle } from "./electron-bundle.ts";

const LIMIT_MS = 10 * 60 * 1000;

const app = join(import.meta.dirname, "..");

const hasElectron = download("Electron", "install-electron", []);
if (hasElectron && process.platform === "darwin") {
  attempt(
    () =>
      brandBundle(
        join(app, "node_modules/electron/dist/Electron.app"),
        join(app, "../docs/images/icon.svg"),
      ),
    "give Electron the app's name and icon",
    "Electron still works as it was. Check the free space and that app/node_modules can be written",
  );
}
download("Chromium for the interface's tests", "playwright", [
  "install",
  "--only-shell",
  "chromium",
]);

function download(name: string, program: string, args: string[]) {
  return attempt(
    () => execFileSync(program, args, { stdio: "inherit", timeout: LIMIT_MS }),
    `download ${name}`,
    "Check the network",
  );
}

function attempt(step: () => void, goal: string, remedy: string) {
  try {
    step();
    return true;
  } catch (error) {
    process.exitCode = 1;
    console.error(
      `Can't ${goal}: ${error}\n${remedy}, then run \`pnpm run postinstall\` in app/.`,
    );
    return false;
  }
}
