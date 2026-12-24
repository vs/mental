import { execFileSync } from "node:child_process";
import { join } from "node:path";

/** Builds what `pnpm start` runs, so no test starts an older build. */
export default function build(): void {
  execFileSync("pnpm", ["build"], {
    cwd: join(import.meta.dirname, "../.."),
    env: { ...process.env, NODE_ENV: "production" },
    stdio: ["ignore", "ignore", "inherit"],
    timeout: 60_000,
  });
}
