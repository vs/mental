import react from "@vitejs/plugin-react";
import { configDefaults, defineConfig } from "vitest/config";

// The viewer is a static page that mentaldbg serve hands out; the core's
// WebAssembly and ELK's worker are files beside it, loaded by URL.
export default defineConfig({
  plugins: [react()],
  base: "./",
  build: { outDir: "dist", emptyOutDir: true, target: "es2022" },
  worker: { format: "es" },
  // The end-to-end tests and the bench run in a browser through Playwright.
  test: { exclude: [...configDefaults.exclude, "tests/e2e/**", "bench/**"] },
});
