import { defineConfig, type EnvironmentOptions } from "vite";

function program(
  input: string,
  file: string,
  format: "es" | "cjs",
): EnvironmentOptions {
  return {
    consumer: "server",
    resolve: { external: ["electron"], noExternal: true },
    build: {
      outDir: "dist/desktop",
      emptyOutDir: false,
      target: "node24",
      rolldownOptions: { input, output: { format, entryFileNames: file } },
    },
  };
}

/** The program and its preload script, which a sandboxed page needs as CommonJS. */
export default defineConfig({
  environments: {
    main: program("desktop/main.ts", "main.js", "es"),
    preload: program("desktop/preload.ts", "preload.cjs", "cjs"),
  },
  builder: {
    buildApp: async (builder) => {
      for (const name of ["main", "preload"]) {
        const environment = builder.environments[name];
        if (environment) await builder.build(environment);
      }
    },
  },
});
