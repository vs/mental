import assert from "node:assert/strict";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";

const manifest = findPackageJSON(import.meta.url);
assert(manifest !== undefined, "The app has a package.json above its code.");

/** The workspace's own, until the app is packed with one. */
export const mentalcPath = join(dirname(manifest), "../target/debug/mentalc");

/** Where `scripts/postinstall.ts` puts the programs that the app runs. */
const downloads = join(dirname(manifest), "node_modules/.cache/mental");

export function toolPath(name: "ty"): string {
  return join(downloads, `${name}-0.0.105`, name);
}
