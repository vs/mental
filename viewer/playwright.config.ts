import { defineConfig } from "@playwright/test";

// The built viewer, driven through the real `mentaldbg serve` in the Chrome
// installed on the machine; `mise run viewer:e2e` builds both first.
export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: true,
  timeout: 30_000,
  expect: { timeout: 5_000 },
  use: {
    channel: "chrome",
    headless: true,
    viewport: { width: 1280, height: 800 },
  },
});
