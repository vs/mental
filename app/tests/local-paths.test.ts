import { execFileSync } from "node:child_process";
import { symlinkSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import {
  afterEach,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import {
  buildFolders,
  refuseLocalPaths,
  rustFlagsHiding,
} from "../scripts/local-paths.ts";
import { REAL_SYSTEM_MS } from "./support/limits.ts";
import { assertOnDisk } from "./support/on-disk.ts";
import { put, writeFiles } from "./support/written-files.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

const HOME = "/Users/someone";

let root: string;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "mental-paths-")));
  onTestFinished(() => rm(root, { recursive: true }));
});

afterEach(() => void vi.unstubAllEnvs());

const NAMES_IT = "holds the path /Users/someone";
const app = () => join(root, "Mental.app");

const putInApp = (path: string, content: string | Buffer) =>
  put(join(app(), path), content);

test.each([
  ["in UTF-8", Buffer.from(`at ${HOME}/a.rs`)],
  ["in UTF-16", Buffer.from(`at ${HOME}/a.rs`, "utf16le")],
  [
    "in UTF-16 at an odd place",
    Buffer.from(`\0${"/Users/someone".split("").join("\0")}\0"\0`, "latin1"),
  ],
  ["at the end", Buffer.from(`at ${HOME}`)],
  ["at the end in UTF-16", Buffer.from(`at ${HOME}`, "utf16le")],
  ["before a full stop", Buffer.from(`It is in ${HOME}. Then`)],
  ...[0x80, 0xbf, 0xc1, 0xf5].map((byte): [string, Buffer] => [
    `before the byte ${byte}, which starts no character,`,
    Buffer.concat([Buffer.from(HOME), Buffer.from([byte])]),
  ]),
])("a file with the path %s is named", async (_, content) => {
  await putInApp("Contents/Resources/deep/mentalc", content);
  await expect(refuseLocalPaths(app(), [HOME])).rejects.toThrow(
    `${app()}/Contents/Resources/deep/mentalc ${NAMES_IT}`,
  );
});

test.each([
  [
    "a longer name",
    `${HOME}s/a ${HOME}-2 ${HOME}_ ${HOME}é ${HOME}`.slice(0, -1),
  ],
  ["a longer name in UTF-16", Buffer.from(`${HOME}s/a`, "utf16le")],
  [
    "a longer name beyond Latin-1 in UTF-16",
    Buffer.from(`${HOME}ж`, "utf16le"),
  ],
  ["a longer name from U+0080", `${HOME}\u0080`],
  ["a longer name to U+10FFFF", `${HOME}\u{10ffff}`],
  ["another case", HOME.toLowerCase()],
  ["nothing", ""],
])("a file with %s isn't refused", async (_, content) => {
  await putInApp("Contents/a", content);
  await refuseLocalPaths(app(), [HOME]);
});

test("each folder is looked for, and a link's target too", async () => {
  await putInApp("a", "nothing");
  await symlink(`${HOME}/x`, join(app(), "link"));
  await expect(refuseLocalPaths(app(), [HOME])).rejects.toThrow(
    `${app()}/link ${NAMES_IT}`,
  );
  await rm(join(app(), "link"));
  await putInApp("b", "see /opt/checkout/a");
  await expect(
    refuseLocalPaths(app(), [HOME, "/opt/checkout"]),
  ).rejects.toThrow(`${app()}/b holds the path /opt/checkout`);
});

test("only the file that is passed over may name a folder", async () => {
  await putInApp("ty", `at ${HOME}`);
  await refuseLocalPaths(app(), [HOME], join(app(), "ty"));
  await putInApp("deep/ty", `at ${HOME}`);
  await expect(
    refuseLocalPaths(app(), [HOME], join(app(), "ty")),
  ).rejects.toThrow(`${app()}/deep/ty ${NAMES_IT}`);
});

test("a path is found wherever the parts that a file is read in end", async () => {
  const encodings = fc.constantFrom("utf8" as const, "utf16le" as const);
  const next = fc.constantFrom("", "/", "s", '"', "/x".repeat(40));
  await assertOnDisk(
    fc.asyncProperty(
      fc.nat(80),
      fc.integer({ min: 1, max: 64 }),
      encodings,
      next,
      async (before, partBytes, encoding, after) => {
        const text = Buffer.from(HOME + after, encoding);
        await putInApp("a", Buffer.concat([Buffer.alloc(before, "-"), text]));
        const refused = await refuseLocalPaths(
          app(),
          [HOME],
          undefined,
          partBytes,
        ).then(
          () => false,
          () => true,
        );
        expect(refused).toBe(after !== "s");
      },
    ),
    { numRuns: 300 },
  );
});

test("a path of regular expression characters is only itself", async () => {
  await putInApp("a", "/Users/jo+n (x)/a");
  await expect(refuseLocalPaths(app(), ["/Users/jo+n (x)"])).rejects.toThrow(
    "holds the path /Users/jo+n (x)",
  );
  await refuseLocalPaths(app(), ["/Users/j.+n (x)"]);
});

test("the build's folders are given with their neutral names, the deepest last", async () => {
  await mkdir(join(root, "real/.cargo"), { recursive: true });
  await mkdir(join(root, "real/work"));
  await mkdir(join(root, "rust"));
  await symlink(join(root, "real"), join(root, "home"));
  vi.stubEnv("HOME", join(root, "home"));
  vi.stubEnv("CARGO_HOME", "");
  expect(buildFolders(join(root, "real/work"), join(root, "rust"))).toEqual([
    { folder: join(root, "home"), neutral: "/home" },
    { folder: join(root, "real"), neutral: "/home" },
    { folder: join(root, "rust"), neutral: "/rust" },
    { folder: join(root, "real/work"), neutral: "/mental" },
    { folder: join(root, "home/.cargo"), neutral: "/cargo" },
    { folder: join(root, "real/.cargo"), neutral: "/cargo" },
  ]);
  await mkdir(join(root, "real/work/.cargo-here"));
  vi.stubEnv("CARGO_HOME", ".cargo-here");
  expect(
    buildFolders(join(root, "real/work"), join(root, "rust")).at(-1),
  ).toEqual({ folder: join(root, "real/work/.cargo-here"), neutral: "/cargo" });
});

test.each([
  ["/", true],
  ["/Users/", true],
  ["/Users", true],
  ["/12/456", true],
  ["/12/4567", false],
  ["/12/45678", false],
])(
  "a home folder of %s is too short to look for: %s",
  async (home, refused) => {
    const rust = join(root, "rust");
    await mkdir(rust);
    vi.stubEnv("HOME", home);
    vi.stubEnv("CARGO_HOME", root);
    const made = () => buildFolders(root, rust);
    if (refused) {
      expect(made).toThrow(
        /^\/\S* is too short to be told from other text, so no file can be checked for it\. Use an account whose home folder is in \/Users, and a checkout, a CARGO_HOME and a Rust whose paths have 8 characters or more$/,
      );
    } else {
      expect(made).toThrow(`ENOENT: no such file or directory, lstat '/12'`);
    }
  },
);

test("a long link to a short folder is refused too", () => {
  vi.stubEnv("HOME", root);
  vi.stubEnv("CARGO_HOME", root);
  symlinkSync("/usr", join(root, "a-long-name"));
  expect(() => buildFolders(root, join(root, "a-long-name"))).toThrow(
    /^\/usr is too short to be told from other text/,
  );
});

test("a Cargo folder that isn't there yet is made, as Cargo would", async () => {
  vi.stubEnv("HOME", root);
  vi.stubEnv("CARGO_HOME", join(root, "new/cargo"));
  expect(buildFolders(root, root).at(-1)).toEqual({
    folder: join(root, "new/cargo"),
    neutral: "/cargo",
  });
  expect(await readdir(join(root, "new/cargo"))).toEqual([]);
});

test("a build keeps the user's own flags and holds neutral paths", async () => {
  const checkout = join(root, "a check=out");
  const files = {
    "a check=out/.cargo/config.toml":
      '[build]\nrustflags = ["--cfg", "from_the_user"]\n',
    "a check=out/Cargo.toml":
      '[workspace]\n[package]\nname = "tool"\nedition = "2024"\n[dependencies]\nshared = { path = "../shared" }\n',
    "a check=out/src/main.rs":
      '#[cfg(from_the_user)]\nfn main() { print!("{}", shared::source()); }\n',
    "shared/Cargo.toml": '[package]\nname = "shared"\nedition = "2024"\n',
    "shared/src/lib.rs": "pub fn source() -> &'static str { file!() }\n",
  };
  await writeFiles(root, files);
  vi.stubEnv("CARGO_HOME", join(root, "cargo"));
  vi.stubEnv("RUSTFLAGS", undefined);
  vi.stubEnv("CARGO_ENCODED_RUSTFLAGS", undefined);
  const said = (program: string, ...args: string[]) =>
    execFileSync(program, args, {
      cwd: checkout,
      encoding: "utf8",
      stdio: "pipe",
    });
  const target = said("rustc", "--print", "host-tuple").trim();
  const folders = [
    { folder: root, neutral: "/home" },
    { folder: checkout, neutral: "/mental" },
  ];
  const flags = () =>
    rustFlagsHiding(folders, checkout, target, join(root, "probe"));
  const ours = [
    `--remap-path-prefix=${root}=/home`,
    `--remap-path-prefix=${checkout}=/mental`,
  ];
  const built = () => {
    said("cargo", "build", "--offline", "--target", target);
    return said(join(checkout, "target", target, "debug/tool"));
  };
  expect(built()).toBe(`${root}/shared/src/lib.rs`);
  expect(flags().split("\x1f")).toEqual(["--cfg", "from_the_user", ...ours]);
  vi.stubEnv("CARGO_ENCODED_RUSTFLAGS", flags());
  expect(built()).toBe("/home/shared/src/lib.rs");
  vi.stubEnv("CARGO_ENCODED_RUSTFLAGS", undefined);
  vi.stubEnv("RUSTFLAGS", "--cfg other");
  expect(flags().split("\x1f")).toEqual(["--cfg", "other", ...ours]);
  vi.stubEnv("RUSTFLAGS", undefined);
  await rm(join(checkout, ".cargo"), { recursive: true });
  expect(flags().split("\x1f")).toEqual(ours);
});
