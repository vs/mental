import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import tools from "./tools.json" with { type: "json" };

const manifest = findPackageJSON(import.meta.url);
assert(manifest !== undefined, "The app has a package.json above its code.");
const app = dirname(manifest);

const checkout = {
  ty: join(app, `node_modules/.cache/mental/ty-${tools.ty.version}/ty`),
  mentalc: join(app, "../target/debug/mentalc"),
};

/**
 * The program that the package holds beside the app, or the checkout's own.
 * Only the package's Electron has the app among its resources, and Node has
 * no resources at all.
 */
export function toolPath(name: "ty" | "mentalc"): string {
  const resources =
    process.resourcesPath && realpathSync(process.resourcesPath);
  return resources === dirname(app) ? join(resources, name) : checkout[name];
}
