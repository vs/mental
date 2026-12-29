import react from "@vitejs/plugin-react";
import { playwright } from "@vitest/browser-playwright";
import { defaultClientConditions } from "vite";
import { defineConfig } from "vitest/config";
import { PAGE_WAIT, REAL_SYSTEM_MS } from "./tests/support/limits.ts";

export default defineConfig({
  test: {
    // Each project has its own workers, and two projects run at once.
    maxWorkers: "50%",
    projects: [
      {
        test: {
          name: "desktop",
          environment: "node",
          include: ["tests/*.test.ts"],
          setupFiles: "tests/support/end-following.ts",
          globalSetup: "tests/support/build.ts",
          hookTimeout: REAL_SYSTEM_MS,
        },
      },
      {
        test: {
          name: "notices",
          environment: "node",
          include: ["tests/notices/*.test.ts"],
          setupFiles: "tests/support/end-following.ts",
          hookTimeout: REAL_SYSTEM_MS,
          // macOS tells of changes late or never while other tests write.
          sequence: { groupOrder: 1 },
          fileParallelism: false,
        },
      },
      {
        plugins: [react()],
        // Found late, a dependency reloads the page under a running test.
        optimizeDeps: {
          entries: ["ui/*main.tsx", "ui/*-worker.ts", "tests/ui/**/*.spec.*"],
        },
        resolve: { conditions: ["worker", ...defaultClientConditions] },
        test: {
          name: "ui",
          include: ["tests/ui/**/*.spec.{ts,tsx}"],
          setupFiles: "tests/support/named-controls.ts",
          testTimeout: 30_000,
          expect: { poll: PAGE_WAIT },
          browser: {
            enabled: true,
            headless: true,
            screenshotFailures: false,
            // The size of the app's main window.
            viewport: { width: 1280, height: 800 },
            provider: playwright(),
            instances: [{ browser: "chromium" }],
          },
        },
      },
    ],
  },
});
