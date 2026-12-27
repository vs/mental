import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { onTestFinished } from "vitest";
import { makeFixture } from "./fixture.ts";

/** A program that runs in place of the process that watches folders. */
export async function watchProgram(text: string): Promise<string> {
  const fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
  const file = join(fixture.root, "stand-in.mjs");
  await writeFile(file, text);
  return file;
}

/**
 * The real program, for which Node's `watch` is the function given here. That
 * one finds Node's own as `watch`.
 */
export function programWatchingWith(replacement: string): Promise<string> {
  const real = join(
    import.meta.dirname,
    "../../desktop/files/watch-process.ts",
  );
  return watchProgram(`import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const { watch } = fs;
    fs.watch = ${replacement};
    syncBuiltinESMExports();
    await import(${JSON.stringify(real)});`);
}
