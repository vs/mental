import { readdir, readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { expect, test, vi } from "vitest";
import { REAL_SYSTEM_MS } from "./support/limits.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

const app = join(import.meta.dirname, "..");
const assets = join(app, "dist/ui/assets");

async function filesOf(folder: string, extension: string): Promise<string> {
  const names = await readdir(folder);
  const files = names.filter((name) => extname(name) === extension);
  const texts = files.map((name) => readFile(join(folder, name), "utf8"));
  return (await Promise.all(texts)).join("\n");
}

const kebabCase = (name: string) =>
  name.replaceAll(/\B[A-Z0-9]/g, (start) => `-${start}`).toLowerCase();

test("the built pages hold the icons they use, and no other", async () => {
  const imports = (await filesOf(join(app, "ui"), ".tsx")).matchAll(
    /import \{([^}]*)\} from "lucide-react"/g,
  );
  const used = [...imports].flatMap(([, names = ""]) => names.match(/\w+/g));
  const built = (await filesOf(assets, ".js")).matchAll(
    /name:["'`]([a-z0-9-]+)["'`],size:24,/g,
  );
  const held = Array.from(built, ([, name]) => name);
  expect(held).toContain("x");
  expect(held.sort()).toEqual(
    [...new Set(used)].map((name) => kebabCase(String(name))).sort(),
  );
});

test("the built pages bring no font of their own", async () => {
  const kinds = (await readdir(assets)).map((name) => extname(name));
  expect(new Set(kinds)).toEqual(new Set([".js", ".css"]));
  expect(await filesOf(assets, ".css")).not.toContain("@font-face");
});
