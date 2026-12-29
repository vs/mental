import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { crateNotices, cratesOf } from "../scripts/crate-notices.ts";
import { REAL_SYSTEM_MS } from "./support/limits.ts";
import {
  CRATES_IO,
  crate,
  metadataOf,
  writeRustDocs,
} from "./support/rust-crates.ts";
import { writeFiles } from "./support/written-files.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

const RULE = `\n${"-".repeat(80)}\n\n`;

let root: string;
let docs: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "mental-crates-"));
  docs = join(root, "rust-docs");
  await writeRustDocs(docs);
});

afterEach(() => rm(root, { recursive: true }));

const write = (files: Record<string, string>) => writeFiles(root, files);

/** The crates' notices, without the standard library's own. */
function noticesOf(...crates: ReturnType<typeof crate>[]): string[] {
  return crateNotices(cratesOf(metadataOf(crates), crates[0]?.name ?? ""), docs)
    .split(RULE)
    .map((notice) => notice.replace(/^Rust's standard library.*\n/gm, ""))
    .filter((notice) => !notice.startsWith("\n"))
    .toSorted();
}

test("only what is built into the program is listed, each version of it", () => {
  const at = (name: string, more = {}) => crate(join(root, name), more);
  const printed = metadataOf(
    [
      at("tool"),
      at("two-2.0.0"),
      at("two-10.0.0"),
      at("deep"),
      at("a-macro", { kind: "proc-macro" }),
      at("of-the-macro"),
      at("for-tests"),
      at("for-its-build"),
      at("of-another-program"),
    ],
    {
      tool: ["two-10.0.0", "two-2.0.0", "a-macro", "for-tests:dev"],
      "two-2.0.0": ["deep", "tool:dev"],
      "two-10.0.0": ["deep", "for-its-build:build"],
      "a-macro": ["of-the-macro"],
    },
  );
  const listed = cratesOf(printed, "tool").map(
    ({ name, version }) => `${name} ${version}`,
  );
  expect(listed.toSorted()).toEqual([
    "deep 1.0.0",
    "tool 1.0.0",
    "two 10.0.0",
    "two 2.0.0",
  ]);
});

test("a program that Cargo doesn't list is named", () => {
  expect(() => cratesOf(metadataOf([]), "tool")).toThrow(
    "Cargo.toml no longer has tool",
  );
});

test("every license text and notice of a crate is taken, its parts' too", async () => {
  await write({
    "one/LICENSE-MIT": "mit\r\n",
    "one/licence.md": "apache\n",
    "one/UNLICENSE": "free\n",
    "one/COPYING": "copy\n",
    "one/COPYRIGHT": "holders\n",
    "one/ThirdPartyNotices.txt": "thanks\n",
    "one/LICENSES/Zlib.txt": "zlib\n",
    "one/terms": "terms\n",
    "one/c/LICENSE": "of the C part\n",
    "one/README.md": "read me\n",
    "one/src/license.rs": "code\n",
    "one/c/copying.h": "code\n",
    "one/LICENSE-empty": " \n",
    "one/target/LICENSE": "a build's\n",
  });
  const one = crate(join(root, "one"), { license_file: "terms" });
  expect(noticesOf(one)).toEqual([
    "one 1.0.0: COPYING\n\ncopy\n",
    "one 1.0.0: COPYRIGHT\n\nholders\n",
    "one 1.0.0: LICENSE-MIT\n\nmit\n",
    "one 1.0.0: LICENSES/Zlib.txt\n\nzlib\n",
    "one 1.0.0: ThirdPartyNotices.txt\n\nthanks\n",
    "one 1.0.0: UNLICENSE\n\nfree\n",
    "one 1.0.0: c/LICENSE\n\nof the C part\n",
    "one 1.0.0: licence.md\n\napache\n",
    "one 1.0.0: terms\n\nterms\n",
  ]);
});

test("a license file outside the crate's folder is the crate's text", async () => {
  await write({ terms: "terms\n", "one/README.md": "" });
  const one = crate(join(root, "one"), { license_file: "../terms" });
  expect(noticesOf(one)).toEqual(["one 1.0.0: ../terms\n\nterms\n"]);
  await rm(join(root, "terms"));
  expect(() => noticesOf(one)).toThrow(
    `ENOENT: no such file or directory, open '${root}/terms'`,
  );
});

test("a text that several crates share is there once, with their names", async () => {
  await write({
    "b/LICENSE": "same\n",
    "a-2.0.0/LICENSE": "same\r\n\r\n",
    "a-1.0.0/LICENSE-MIT": "\nsame\n",
    "a-1.0.0/NOTICE": "thanks\n",
  });
  const crates = ["b", "a-2.0.0", "a-1.0.0"].map((name) =>
    crate(join(root, name)),
  );
  const folded = [
    "a 1.0.0: LICENSE-MIT\na 2.0.0: LICENSE\nb 1.0.0: LICENSE\n\nsame\n",
    "a 1.0.0: NOTICE\n\nthanks\n",
  ];
  const needs = { b: ["a-2.0.0", "a-1.0.0"] };
  for (const listed of [crates, crates.toReversed()]) {
    const text = crateNotices(cratesOf(metadataOf(listed, needs), "b"), docs);
    expect(text.split(RULE)).toEqual(expect.arrayContaining(folded));
  }
});

test.each([
  [
    "git+https://example.com/r?rev=1#1",
    "\n  https://example.com/r at commit 1",
  ],
  [null, ""],
])(
  "a crate from the repository %s has its root's text",
  async (source, address) => {
    await write({
      "outside/LICENSE": "not its own\n",
      "outside/repository/.git/HEAD": "",
      "outside/repository/LICENSE": "the root's\n",
      "outside/repository/crates/one/vendor/LICENSE": "a part's\n",
    });
    const folder = join(root, "outside/repository/crates/one");
    expect(noticesOf(crate(folder, { source }))).toEqual([
      `one 1.0.0: LICENSE of its repository${address}\n\nthe root's\n`,
      `one 1.0.0: vendor/LICENSE${address}\n\na part's\n`,
    ]);
  },
);

test.each([
  ["without a license", {}, "LICENSE of its repository\n\nthe root's\n"],
  ["with its own", { "r/a/one/LICENSE": "own\n" }, "LICENSE\n\nown\n"],
])(
  "a crate %s has the notices of the folders above it in its repository",
  async (_, own, license) => {
    await write({
      NOTICE: "not its own\n",
      "r/.git/HEAD": "",
      "r/LICENSE": "the root's\n",
      "r/NOTICE": "thanks\n",
      "r/notice.py": "code\n",
      "r/LICENSES/Zlib.txt": "zlib\n",
      "r/a/COPYRIGHT": "holders\n",
      "r/a/one/README.md": "",
      ...own,
    });
    expect(noticesOf(crate(join(root, "r/a/one")))).toEqual(
      [
        "one 1.0.0: COPYRIGHT of its repository\n\nholders\n",
        `one 1.0.0: ${license}`,
        "one 1.0.0: NOTICE of its repository\n\nthanks\n",
      ].toSorted(),
    );
  },
);

test.each([
  ["https://example.com/one", CRATES_IO, "https://example.com/one"],
  ["https://example.com/one", null, "https://example.com/one"],
  ["http://ann:secret@example.com/one", CRATES_IO, "http://example.com/one"],
  [null, CRATES_IO, "https://crates.io/crates/one/1.0.0"],
  ["https://", CRATES_IO, "https://crates.io/crates/one/1.0.0"],
  ["git@example.com:one", CRATES_IO, "https://crates.io/crates/one/1.0.0"],
  [
    "ssh://git@example.com/one",
    CRATES_IO,
    "https://crates.io/crates/one/1.0.0",
  ],
  [
    "https://example.com/other",
    "git+https://ann:secret@example.com/one?token=secret#12ab",
    "https://example.com/one at commit 12ab",
  ],
  [
    null,
    "git+ssh://git@example.com/one#12ab",
    "ssh://example.com/one at commit 12ab",
  ],
])(
  "a crate with the repository %s from %s has its address below its name",
  async (repository, source, address) => {
    await write({ "one/LICENSE": "one's\n", "one/NOTICE": "thanks\n" });
    const one = crate(join(root, "one"), { repository, source });
    expect(noticesOf(one)).toEqual([
      `one 1.0.0: LICENSE\n  ${address}\n\none's\n`,
      `one 1.0.0: NOTICE\n  ${address}\n\nthanks\n`,
    ]);
  },
);

test.each([[null], ["registry+https://example.com/index"]])(
  "a crate from %s without a repository has no address",
  async (source) => {
    await write({ "one/LICENSE": "one's\n" });
    expect(noticesOf(crate(join(root, "one"), { source }))).toEqual([
      "one 1.0.0: LICENSE\n\none's\n",
    ]);
  },
);

test("a text outside the crate's repository isn't taken for its own", async () => {
  await write({
    "outside/.git/HEAD": "",
    "outside/LICENSE": "not its own\n",
    "outside/repository/.git/HEAD": "",
    "outside/repository/one/README.md": "",
    "outside/published/one/README.md": "",
  });
  const refused = (folder: string, source: string | null) =>
    expect(() =>
      noticesOf(crate(join(root, "outside", folder), { source })),
    ).toThrow(`one 1.0.0 has no license text in ${root}/outside/${folder}`);
  refused("repository/one", null);
  refused("published/one", "registry+https://example.com/index");
});

test("a crate in no repository has only its own files", async () => {
  await write({ LICENSE: "not its own\n", "one/README.md": "" });
  expect(() => noticesOf(crate(join(root, "one"), { source: null }))).toThrow(
    `one 1.0.0 has no license text in ${root}/one`,
  );
});

test.each([
  ["MIT", ["MIT"]],
  ["MIT/Apache-2.0", ["Apache-2.0", "MIT"]],
  ["Zlib OR MIT", ["MIT"]],
  ["(MIT OR Apache-2.0) AND ISC", ["Apache-2.0", "ISC", "MIT"]],
])(
  "a crate without a text gets the standard ones of %s",
  async (license, ids) => {
    await write({ "bare/README.md": "" });
    const bare = crate(join(root, "bare"), { license, authors: ["Ann", "Bo"] });
    expect(noticesOf(bare)).toEqual(
      ids.map(
        (id) =>
          `bare 1.0.0: the standard text of ${id}, since the crate by Ann, Bo comes without one\n\nstandard ${id}\n`,
      ),
    );
  },
);

test("a crate without a text or authors says so", async () => {
  await write({ "bare/README.md": "" });
  expect(noticesOf(crate(join(root, "bare"), { license: "MIT" }))).toEqual([
    "bare 1.0.0: the standard text of MIT, since the crate by unnamed authors comes without one\n\nstandard MIT\n",
  ]);
});

test.each([
  ["Zlib", "Zlib"],
  ["MIT AND Zlib", "MIT AND Zlib"],
  ["Apache-2.0 WITH LLVM-exception", "Apache-2.0 WITH LLVM-exception"],
  [null, "no license"],
])(
  "a crate without a text under %s is refused by name",
  async (license, named) => {
    await write({ "bare/NOTICE": "thanks\n" });
    expect(() => noticesOf(crate(join(root, "bare"), { license }))).toThrow(
      `bare 1.0.0 has no license text in ${root}/bare, and Rust brings no standard text for what it names: ${named}. Ask its authors for a text, or use another crate`,
    );
  },
);

test("Rust's own licenses are those that its notices name", async () => {
  await write({ "one/LICENSE": "one's\n" });
  const text = crateNotices(
    cratesOf(metadataOf([crate(join(root, "one"))]), "one"),
    docs,
  );
  expect(text.split(RULE)).toEqual([
    "Rust's standard library: Apache-2.0, as rust.html says\n\nstandard Apache-2.0\n",
    "Rust's standard library: MIT, as rust.html says\n\nstandard MIT\n",
    "one 1.0.0: LICENSE\n\none's\n",
  ]);
});

test("notices of Rust that name none of its licenses are refused", async () => {
  await writeFile(join(docs, "COPYRIGHT-library.html"), "PERMITS");
  expect(() => crateNotices([], docs)).toThrow(
    `${docs}/COPYRIGHT-library.html names no license whose text is in ${docs}/licenses`,
  );
});
