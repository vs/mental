import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  root: "ui",
  base: "./",
  plugins: [react()],
  build: {
    outDir: "../dist/ui",
    emptyOutDir: true,
    target: "chrome156",
    rolldownOptions: { input: ["ui/index.html", "ui/manage.html"] },
  },
});
