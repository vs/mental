import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { brandBundle } from "./electron-bundle.ts";
import { installTool, tools } from "./tools.ts";

const LIMIT_MS = 10 * 60 * 1000;
const CHECK_NETWORK = "Check the network";

const app = join(import.meta.dirname, "..");

const hasElectron = await download("Electron", "install-electron", []);
if (hasElectron && process.platform === "darwin") {
  await attempt(
    () =>
      brandBundle(
        join(app, "node_modules/electron/dist/Electron.app"),
        join(app, "../docs/images/icon.svg"),
      ),
    "give Electron the app's name and icon",
    "Let other installs end, check the free space and that app/node_modules can be written",
  );
}
await download("Chromium for the interface's tests", "playwright", [
  "install",
  "--only-shell",
  "chromium",
]);
for (const [name, tool] of Object.entries(tools)) {
  await attempt(
    () => installTool(join(app, "node_modules/.cache/mental"), name, tool),
    `download ${name}`,
  );
}

function download(name: string, program: string, args: string[]) {
  return attempt(
    () => execFileSync(program, args, { stdio: "inherit", timeout: LIMIT_MS }),
    `download ${name}`,
    CHECK_NETWORK,
  );
}

/** Without a `remedy`, the step's own errors say what to do. */
async function attempt(step: () => unknown, goal: string, remedy?: string) {
  try {
    await step();
    return true;
  } catch (error) {
    process.exitCode = 1;
    const start = remedy ? `${remedy}, then` : "Then";
    console.error(
      `Can't ${goal}: ${error}\n${start} run \`pnpm run postinstall\` in app/.`,
    );
    return false;
  }
}
