import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";

/** Where `scripts/postinstall.ts` puts the programs that the app runs. */
const downloads = join(
  dirname(findPackageJSON(import.meta.url) as string),
  "node_modules/.cache/mental",
);

export function toolPath(name: "ty"): string {
  return join(downloads, `${name}-0.0.105`, name);
}
