import { mkdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

export const CRATES_IO =
  "registry+https://github.com/rust-lang/crates.io-index";

/** A crate as `cargo metadata` prints it; its folder is `name` or `name-1.0.0`. */
export function crate(folder: string, more: object = {}) {
  const [, name, version = "1.0.0"] = /^(.+?)(?:-(\d[\d.]*))?$/.exec(
    basename(folder),
  ) as unknown as [string, string, string | undefined];
  const { kind = "lib", ...given } = more as { kind?: string };
  return {
    id: basename(folder),
    name,
    version,
    authors: [],
    license: null,
    license_file: null,
    source: null,
    repository: null,
    manifest_path: join(folder, "Cargo.toml"),
    targets: [{ kind: [kind] }],
    ...given,
  };
}

/** By a crate's folder name, those it needs; `:dev` and `:build` say for what. */
export function metadataOf(
  packages: ReturnType<typeof crate>[],
  needs: Record<string, string[]> = {},
): string {
  const nodes = packages.map(({ id }) => ({
    id,
    deps: (needs[id] ?? []).map((need) => {
      const [pkg, kind = null] = need.split(":");
      return { pkg, dep_kinds: [{ kind, target: null }] };
    }),
  }));
  return JSON.stringify({ packages, resolve: { nodes } });
}

/** What Rust's documentation folder holds about licenses. */
export async function writeRustDocs(docs: string): Promise<void> {
  await mkdir(join(docs, "licenses"), { recursive: true });
  for (const id of ["Apache-2.0", "GPL-2.0-only", "ISC", "MIT"]) {
    await writeFile(join(docs, "licenses", `${id}.txt`), `standard ${id}\n`);
  }
  await writeFile(
    join(docs, "COPYRIGHT-library.html"),
    "<p>License: MIT OR Apache-2.0, LGPL-2.1-or-later, no DISCLAIMER</p>",
  );
}
