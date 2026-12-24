import { execFileSync } from "node:child_process";

const LIMIT_MS = 10 * 60 * 1000;

const downloads = [
  { name: "Electron", program: "install-electron", args: [] },
  {
    name: "Chromium for the interface's tests",
    program: "playwright",
    args: ["install", "--only-shell", "chromium"],
  },
];

for (const { name, program, args } of downloads) {
  try {
    execFileSync(program, args, { stdio: "inherit", timeout: LIMIT_MS });
  } catch (error) {
    process.exitCode = 1;
    console.error(
      `Can't download ${name}: ${error}\nCheck the network, then run \`pnpm run postinstall\` in app/.`,
    );
  }
}
