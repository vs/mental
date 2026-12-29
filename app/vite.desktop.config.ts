import { defineConfig, type EnvironmentOptions } from "vite";

function program(
  input: string,
  file: string,
  format: "es" | "cjs",
  emptyOutDir: boolean,
): EnvironmentOptions {
  return {
    consumer: "server",
    resolve: { external: ["electron"], noExternal: true },
    build: {
      outDir: "dist/desktop",
      emptyOutDir,
      target: "node24",
      rolldownOptions: { input, output: { format, entryFileNames: file } },
    },
  };
}

/**
 * The program, whose build empties the folder, then its preload script, which a
 * sandboxed page needs as CommonJS, and the process that watches folders.
 */
export default defineConfig({
  environments: {
    main: program("desktop/main.ts", "main.js", "es", true),
    preload: program("desktop/preload.ts", "preload.cjs", "cjs", false),
    watch: program(
      "desktop/files/watch-process.ts",
      "watch-process.js",
      "es",
      false,
    ),
  },
  builder: {
    buildApp: async (builder) => {
      for (const name of ["main", "preload", "watch"]) {
        const environment = builder.environments[name];
        if (environment) await builder.build(environment);
      }
    },
  },
});
