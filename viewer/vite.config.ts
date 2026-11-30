import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The viewer is a static page that mentaldbg serve hands out; the core's
// WebAssembly and ELK's worker are files beside it, loaded by URL.
export default defineConfig({
  plugins: [react()],
  base: "./",
  build: { outDir: "dist", emptyOutDir: true, target: "es2022" },
  worker: { format: "es" },
});
