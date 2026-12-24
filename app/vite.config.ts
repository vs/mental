import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/** The page. */
export default defineConfig({
  root: "ui",
  base: "./",
  plugins: [react()],
  build: {
    outDir: "../dist/ui",
    emptyOutDir: true,
    target: "chrome156",
    // The page's policy refuses fonts and images inlined as `data:`.
    assetsInlineLimit: 0,
  },
});
