import { defineConfig } from "@playwright/test";

// `mise run viewer:bench`: the built viewer on a generated model of 5,000
// sites, in the Chrome installed on the machine, one test at a time so the
// numbers do not share the machine.
export default defineConfig({
  testDir: ".",
  workers: 1,
  timeout: 180_000,
  use: {
    channel: "chrome",
    headless: true,
    viewport: { width: 1280, height: 800 },
  },
});
