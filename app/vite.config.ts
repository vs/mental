import react from "@vitejs/plugin-react";
import { defaultClientConditions, defineConfig } from "vite";

export default defineConfig({
  root: "ui",
  base: "./",
  plugins: [react()],
  // Some packages for a browser write HTML into the page where others don't.
  resolve: { conditions: ["worker", ...defaultClientConditions] },
  build: {
    outDir: "../dist/ui",
    emptyOutDir: true,
    target: "chrome156",
    rolldownOptions: { input: ["ui/index.html", "ui/manage.html"] },
  },
});
