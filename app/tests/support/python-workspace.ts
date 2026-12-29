import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** A uv workspace without links in its path, with one member and a package. */
export async function makeWorkspace(folder: string) {
  const root = join(folder, "work");
  const member = join(root, "packages/one");
  const sitePackages = join(root, ".venv/lib/python3.13/site-packages");
  await mkdir(member, { recursive: true });
  await mkdir(join(sitePackages, "late-1.0.dist-info"), { recursive: true });
  const files = {
    "pyproject.toml": "[tool.uv.workspace]\nmembers = ['packages/*']\n",
    "uv.lock":
      'version = 1\n[manifest]\nmembers = ["one"]\n[[package]]\nname = "one"\nversion = "1"\nsource = { editable = "packages/one" }\n',
    ".python-version": "3.13\n",
    ".venv/pyvenv.cfg": "home = /none\n",
    "README.md": "",
    "root.py": "",
    "packages/one/pyproject.toml": '[project]\nname = "one"\n',
    "packages/one/one.py": "",
  };
  for (const [name, text] of Object.entries(files)) {
    await writeFile(join(root, name), text);
  }
  /** As uv does for a root that is a package without a `src` folder. */
  const installRoot = () =>
    writeFile(join(sitePackages, "_root.pth"), `${root}\n`);
  return { root, member, installRoot };
}
