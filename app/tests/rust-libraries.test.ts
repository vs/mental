import type * as fsPromises from "node:fs/promises";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { basename, dirname, join } from "node:path";
import * as fc from "fast-check";
import {
  afterAll,
  beforeAll,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { dispatch } from "../desktop/dispatch.ts";
import { Failure } from "../desktop/failure.ts";
import { desktopHandlers } from "../desktop/handlers.ts";
import { librariesOf } from "../desktop/libraries/index.ts";
import {
  cargoMetadata,
  rustInstalled,
  rustSource,
} from "../desktop/libraries/rust.ts";
import { factsAbout } from "../desktop/navigation/usage-facts.ts";
import { WorkspaceStore } from "../desktop/workspaces.ts";
import type { Libraries, Repository } from "../host/contract.ts";
import { type Fixture, makeFixture } from "./support/fixture.ts";
import { REAL_SYSTEM_MS } from "./support/limits.ts";
import { assertOnDisk } from "./support/on-disk.ts";
import { standIn } from "./support/stand-in.ts";
import { standInWindows } from "./support/stand-in-windows.ts";
import { unchangingRepository } from "./support/unchanging-repository.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

vi.mock("node:fs/promises", { spy: true });
vi.mock("node:os", { spy: true });

/** Holds the stand-ins for `cargo` and `rustc`: the app asks for PATH once. */
let programs: string;
let fixture: Fixture;
let repository: Repository;

beforeAll(async () => {
  programs = await realpath(await mkdtemp(join(tmpdir(), "mental-programs-")));
  await standIn(
    join(programs, "shell"),
    `printf '\\0PATH=%s\\0' '${programs}:/usr/bin:/bin'`,
  );
});

afterAll(() => rm(programs, { recursive: true }));

beforeEach(async () => {
  fixture = await makeFixture();
  onTestFinished(async () => {
    vi.unstubAllEnvs();
    await fixture.remove();
  });
  vi.stubEnv("SHELL", join(programs, "shell"));
  repository = {
    id: "6f0f2f0e-55a5-4c0e-9a55-0f7e35a1c001",
    name: basename(fixture.tool),
    path: fixture.tool,
    shownPath: fixture.tool,
    languages: ["rust"],
    state: "present",
    trusted: true,
  };
  await put(join(standard(), "core/src/lib.rs"));
  await rustcSays(`${sysroot()}\n`);
});

const sysroot = () => join(fixture.root, "toolchain");
const standard = () => join(sysroot(), "lib/rustlib/src/rust/library");
const registry = (name: string) =>
  join(fixture.root, "cargo/registry/src/index", name);

async function put(path: string, text = ""): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

async function rustcSays(sysroot: string) {
  const script = `[ "$1" = --version ] && echo 'rustc 1.99.0 (abc 2026)' || printf %b '${sysroot}'`;
  await standIn(join(programs, "rustc"), script);
}

/** Those of `cargo` that the app sets: a failed test prints what is recorded. */
const RECORDED =
  "PATH|MISE_AUTO_INSTALL|MISE_SAFE|RUSTUP_AUTO_INSTALL|RUSTUP_TOOLCHAIN|CARGO_CACHE_RUSTC_INFO|CARGO_NET_OFFLINE|CARGO_TERM_COLOR";

/** Has `cargo` answer with a text, or fail with a message. */
async function cargoSays(stdout: string, stderr?: string): Promise<void> {
  await put(join(fixture.root, "stdout"), stdout);
  await put(join(fixture.root, "stderr"), stderr);
  await standIn(
    join(programs, "cargo"),
    `cd '${fixture.root}'; echo . >> runs; { echo "$OLDPWD $*"; env | grep -E '^(${RECORDED})=' | sort; } > run
cat stdout; cat stderr >&2; exit ${stderr === undefined ? 0 : 101}`,
  );
}

interface Crate {
  id: string;
  /** Its folder. */
  at: string;
  version?: string;
  source?: string | null;
  needs?: string[];
  member?: boolean;
}

function metadataOf(crates: Crate[]) {
  return {
    packages: crates.map(({ id, at, version = "1.0.0", source }) => ({
      id,
      name: id.replace(/@.*/, ""),
      version,
      source: source === undefined ? "registry+https://index" : source,
      manifest_path: join(at, "Cargo.toml"),
    })),
    workspace_members: crates.filter((each) => each.member).map(({ id }) => id),
    resolve: {
      nodes: crates.map(({ id, needs = [] }) => ({
        id,
        deps: needs.map((pkg) => ({ name: "renamed", pkg })),
      })),
    },
  };
}

const toolCrate = (...needs: string[]): Crate => ({
  id: "tool",
  at: fixture.tool,
  source: null,
  needs,
  member: true,
});

const cargoLists = (...crates: Crate[]) =>
  cargoSays(JSON.stringify(metadataOf(crates)));

/** How many times `cargo` ran. */
const runs = async () =>
  (await readFile(join(fixture.root, "runs"), "utf8")).length / 2;

const metadata = (limitMs?: number) =>
  cargoMetadata(unchangingRepository(repository), limitMs);
const libraries = () =>
  librariesOf(unchangingRepository(repository), new AbortController().signal);
const describe = ({ found }: Libraries) =>
  found.map(({ name, version, direct }) =>
    [name, version, ...(direct ? ["direct"] : [])].join(" "),
  );

async function trusted() {
  const store = new WorkspaceStore(join(fixture.root, "data"));
  const { id } = await store.create("Tools");
  const { id: repository } = await store.add(id, fixture.tool);
  await store.trust(repository, fixture.tool);
  const { handlers, stop } = desktopHandlers(
    store,
    standInWindows({ pickFolder: async () => fixture.tool }),
  );
  onTestFinished(stop);
  const ask = (name: string, params: object = {}) =>
    dispatch(handlers, name, { repository, ...params });
  return {
    ask,
    read: (path: string) => ask("files.read", { path }),
    gone: (path: string) =>
      dispatch(handlers, "files.gone", { files: [{ repository, path }] }),
  };
}

test("Cargo runs in the repository, and may change and download nothing", async () => {
  vi.stubEnv("CARGO_TERM_COLOR", "always");
  vi.stubEnv("RUSTUP_TOOLCHAIN", "nightly");
  await cargoLists(toolCrate());
  await metadata();
  const run = await readFile(join(fixture.root, "run"), "utf8");
  expect(run.trimEnd().split("\n")).toEqual([
    `${fixture.tool} metadata --format-version 1 --locked --offline`,
    "CARGO_CACHE_RUSTC_INFO=0",
    "CARGO_NET_OFFLINE=true",
    "CARGO_TERM_COLOR=never",
    "MISE_AUTO_INSTALL=0",
    "MISE_SAFE=1",
    `PATH=${programs}:/usr/bin:/bin`,
    "RUSTUP_AUTO_INSTALL=0",
  ]);
});

test("libraries are what the repository's members need", async () => {
  const { base, tool } = fixture;
  await put(join(registry("rand-1"), "src/lib.rs"));
  await put(join(registry("rand-1"), "Cargo.toml"));
  await put(join(registry("rand-1"), ".git/config"));
  await symlink(base, join(registry("rand-1"), "linked"));
  await cargoLists(
    { ...toolCrate("part", "rand@1", "Dev_dep"), needs: ["part", "Dev_dep"] },
    { ...toolCrate("rand@1", "base"), id: "part", at: join(tool, "part") },
    { ...toolCrate("apart-needs"), id: "apart", at: join(tool, "../apart") },
    { id: "rand@1", at: registry("rand-1"), needs: ["rand@0"] },
    { id: "rand@0", at: registry("rand-0"), version: "0.9.0" },
    { id: "Dev_dep", at: registry("dev-dep") },
    { id: "base", at: base, source: null, needs: ["rand@1"] },
    { id: "apart-needs", at: registry("apart-needs") },
  );
  const { found, problems } = await libraries();
  expect(problems).toEqual([]);
  expect(describe({ found, problems })).toEqual([
    "base 1.0.0 direct",
    "Dev_dep 1.0.0 direct",
    "rand 0.9.0",
    "rand 1.0.0 direct",
    "Rust 1.99.0",
  ]);
  expect(found[0]).toMatchObject({
    root: base,
    files: ["Cargo.lock", "Cargo.toml", "src/lib.rs"],
    localPath: base,
  });
  expect(found[3]).toMatchObject({
    root: registry("rand-1"),
    files: ["Cargo.toml", "src/lib.rs"],
    localPath: null,
  });
  expect(found[4]).toEqual({
    name: "Rust",
    version: "1.99.0",
    direct: false,
    standard: true,
    root: standard(),
    files: ["core/src/lib.rs"],
    localPath: null,
  });
});

test("libraries of one name and version keep their order", async () => {
  const twins = ["b", "a"].map((id) => ({ id, at: registry(id) }));
  await cargoLists(toolCrate("a", "b"), ...twins);
  const answer = JSON.parse(
    await readFile(join(fixture.root, "stdout"), "utf8"),
  );
  for (const each of answer.packages) each.name = "one";
  const inOrder = async () => {
    await cargoSays(JSON.stringify(answer));
    return (await libraries()).found.map(({ root }) => root);
  };
  const roots = [registry("a"), registry("b"), standard()];
  expect(await inOrder()).toEqual(roots);
  answer.packages.reverse();
  expect(await inOrder()).toEqual(roots);
});

test("a library that can't be read holds back no other", async () => {
  const at = registry("shut");
  await put(join(at, "Cargo.toml"));
  await put(join(registry("two"), "Cargo.toml"));
  await chmod(at, 0);
  await cargoLists(
    toolCrate("shut", "two"),
    { id: "shut", at },
    { id: "two", at: registry("two") },
  );
  const one = await libraries();
  expect(describe(one)).toEqual(["two 1.0.0 direct", "Rust 1.99.0"]);
  expect(one.problems).toEqual([
    {
      message: expect.stringMatching(
        `^shut 1.0.0 isn't listed: ${at} can't be opened: `,
      ),
      command: null,
      asksTrust: false,
      cargoMessage: null,
    },
  ]);
  const inLoop = registry("in-loop");
  await symlink(inLoop, inLoop);
  await mkdir(join(fixture.base, "shut"), { mode: 0 });
  await chmod(standard(), 0);
  await cargoLists(
    toolCrate("shut", "two", "in-loop", "base"),
    { id: "shut", at },
    { id: "two", at: registry("two") },
    { id: "in-loop", at: inLoop },
    { id: "base", at: fixture.base, source: null },
  );
  const four = await libraries();
  for (const each of [at, standard(), join(fixture.base, "shut")]) {
    await chmod(each, 0o700);
  }
  expect(describe(four)).toEqual(["two 1.0.0 direct"]);
  expect(four.problems.map(({ message }) => message)).toEqual([
    expect.stringMatching(/^Rust 1\.99\.0 isn't listed \(and 3 more\): /),
  ]);
});

test("another member of a workspace around the repository is a library", async () => {
  await cargoLists(toolCrate("base"), {
    id: "base",
    at: fixture.base,
    source: null,
    member: true,
  });
  expect((await libraries()).found[0]).toMatchObject({
    name: "base",
    direct: true,
    localPath: fixture.base,
  });
});

const listsBoth = ["alib 1.2.0 direct", "blib 0.3.1", "shared 1.0.0 direct"];

test("each language's libraries are listed beside the other's problem", async () => {
  repository = {
    ...repository,
    path: fixture.svcLive,
    languages: ["python", "rust"],
  };
  const own = { ...toolCrate("blib-rs"), at: fixture.svcLive };
  await cargoLists(own, { id: "blib-rs", at: registry("blib-rs") });
  const both = await libraries();
  expect(both.problems).toEqual([]);
  expect(describe(both).slice(0, 4)).toEqual([
    ...listsBoth.slice(0, 2),
    "blib-rs 1.0.0 direct",
    ...listsBoth.slice(2),
  ]);
  expect(both.found.slice(4).map(({ name }) => name)).toEqual([
    "Python",
    "Rust",
  ]);
  repository = { ...repository, trusted: false };
  const untrusted = await libraries();
  expect(describe(untrusted).slice(0, 3)).toEqual(listsBoth);
  expect(untrusted.problems).toEqual([
    {
      message: expect.stringContaining("once you trust it"),
      command: null,
      asksTrust: true,
      cargoMessage: null,
    },
  ]);
  await rm(join(fixture.svcLive, ".venv"), { recursive: true });
  expect((await libraries()).problems).toEqual([
    {
      message: expect.stringContaining("no Python environment"),
      command: "uv sync",
      asksTrust: false,
      cargoMessage: null,
    },
    expect.objectContaining({ asksTrust: true }),
  ]);
});

const cannotLock = (lock: string) =>
  `error: cannot update the lock file ${lock} because --locked was passed to prevent this\n`;

test.each<[string, (tool: string) => string, (tool: string) => object]>([
  [
    "a stale lockfile",
    (tool) => cannotLock(`${tool}/Cargo.lock`),
    (tool) => ({
      message: `${tool}/Cargo.lock doesn't match what the Cargo.toml files ask for. Run cargo fetch in ${tool} to update it.`,
      command: "cargo fetch",
    }),
  ],
  [
    "a stale lockfile, as an older Cargo says it",
    (tool) =>
      `error: the lock file ${tool}/Cargo.lock needs to be updated but --locked was passed to prevent this\n`,
    () => ({ command: "cargo fetch" }),
  ],
  [
    "no lockfile in the workspace around it",
    (tool) =>
      `${cannotLock(`${dirname(tool)}/Cargo.lock`)}help: to generate the lock file without accessing the network, remove the --locked flag and use --offline instead.\n`,
    (tool) => ({
      message: `${dirname(tool)} has no Cargo.lock, which says the versions of its libraries. Run cargo generate-lockfile there.`,
      command: "cargo generate-lockfile",
    }),
  ],
  [
    "a Git library that isn't downloaded",
    () => "error: you are in the offline mode (--offline)\n",
    (tool) => ({
      message: `Some libraries of ${tool} aren't downloaded. Run cargo fetch there.`,
      command: "cargo fetch",
    }),
  ],
  [
    "a local library whose folder is gone",
    (tool) => `error: no matching package named \`gone\` found
location searched: ${dirname(tool)}/gone
required by package \`tool v0.1.0 (${tool})\`
note: offline mode (via \`--offline\`) can sometimes cause surprising resolution failures
`,
    (tool) => ({
      message: `Cargo can't list the libraries of ${tool}. Run cargo tree --locked --offline there to see why, then correct what it names.`,
      command: "cargo tree --locked --offline",
    }),
  ],
  [
    "a library of the registry that isn't downloaded",
    () => `error: no matching package named \`itoa\` found
location searched: crates.io index
note: offline mode (via \`--offline\`) can sometimes cause surprising resolution failures
`,
    () => ({ command: "cargo fetch" }),
  ],
  [
    "a toolchain that isn't installed",
    () => "error: toolchain '1.80.0-aarch64-apple-darwin' is not installed\n",
    (tool) => ({
      message: `The Rust toolchain that ${tool} asks for isn't installed. Run rustup toolchain install there.`,
      command: "rustup toolchain install",
    }),
  ],
  [
    "a manifest with an error",
    () => "error: invalid key\n1 | edition = 2021 x\n",
    (tool) => ({
      message: `Cargo can't list the libraries of ${tool}. Run cargo tree --locked --offline there to see why, then correct what it names.`,
      command: "cargo tree --locked --offline",
    }),
  ],
])("%s is a problem with its command", async (_name, stderr, problem) => {
  await cargoSays("", stderr(fixture.tool));
  expect(await libraries()).toMatchObject({
    found: [],
    problems: [
      {
        ...problem(fixture.tool),
        cargoMessage: stderr(fixture.tool).trim(),
        asksTrust: false,
      },
    ],
  });
});

test("a Cargo that fails is quoted without a password, and only in the list", async () => {
  await cargoSays("", "error: no answer from https://me:pw@a.dev/x\n");
  const { ask, read } = await trusted();
  expect(await ask("libraries.list")).toMatchObject({
    value: {
      problems: [{ cargoMessage: "error: no answer from https://***@a.dev/x" }],
    },
  });
  expect(await read(join(registry("one"), "src/lib.rs"))).toEqual({
    ok: false,
    error: {
      category: "unavailable",
      message: expect.stringContaining("Run cargo tree --locked --offline"),
    },
  });
});

test("a stale lockfile whose path has a zero character leaves Cargo's words", async () => {
  await cargoSays("", cannotLock("/\0/Cargo.lock"));
  expect(await libraries()).toMatchObject({
    problems: [
      {
        message: expect.stringContaining("Cargo can't list the libraries of"),
        command: "cargo tree --locked --offline",
        cargoMessage: expect.stringContaining("cannot update the lock file"),
      },
    ],
  });
});

test("a Cargo that fails without a word has no message", async () => {
  await cargoSays("", "\n");
  expect(await libraries()).toMatchObject({
    problems: [{ cargoMessage: null }],
  });
});

test.each([
  ["rustc without sources", "", "rustup component add rust-src"],
  ["a rustc that prints no folder", "nowhere", "rustc --print sysroot"],
  ["a rustc that prints part of a path", "tool\n", "rustc --print sysroot"],
  [
    "a rustc that prints a zero character",
    "/tool\\0000chain\n",
    "rustc --print sysroot",
  ],
])("%s leaves the crates listed", async (_name, printed, command) => {
  await cargoLists(toolCrate("one"), { id: "one", at: registry("one") });
  await rustcSays(printed || `${fixture.root}\n`);
  const listed = await libraries();
  expect(describe(listed)).toEqual(["one 1.0.0 direct"]);
  expect(listed.problems).toEqual([
    {
      message: expect.stringMatching(
        new RegExp(`${fixture.tool}.* so it isn't listed\\. Run ${command} `),
      ),
      command,
      asksTrust: false,
      cargoMessage: null,
    },
  ]);
});

test("a rustc that fails has no answer, whatever it prints", async () => {
  await cargoLists(toolCrate());
  await standIn(join(programs, "rustc"), "echo /; exit 1");
  expect((await libraries()).problems).toHaveLength(1);
});

test("without a cargo on the user's PATH, the problem says so", async () => {
  await rm(join(programs, "cargo"), { force: true });
  expect(await libraries()).toEqual({
    found: [],
    problems: [
      {
        message:
          "cargo can't be started: Error: spawn cargo ENOENT. Install it, or correct the PATH your login shell sets, then restart the app.",
        command: null,
        asksTrust: false,
        cargoMessage: null,
      },
    ],
  });
});

test("a cargo that hangs or writes without end is ended", async () => {
  await standIn(join(programs, "cargo"), "sleep 60");
  await expect(metadata(300)).rejects.toMatchObject({
    category: "unavailable",
    message: expect.stringContaining("cargo didn't finish within 0.3 s"),
  });
  await standIn(
    join(programs, "cargo"),
    "head -c 50000001 /dev/zero; sleep 60",
  );
  await expect(metadata()).rejects.toMatchObject({
    message: expect.stringContaining("cargo wrote more than 50 MB"),
  });
});

const crate = fc.record({
  id: fc.constantFrom("one", "two", "three"),
  at: fc.constantFrom("/one", "relative"),
  version: fc.constantFrom("1.0.0", "", "1 0"),
  source: fc.constantFrom(null, "registry"),
  needs: fc.array(fc.constantFrom("one", "two", "missing"), { maxLength: 2 }),
  member: fc.boolean(),
});

test("any answer of Cargo's gives metadata or an error", async () => {
  await cargoSays("");
  const kinds = new Set<string>();
  const answers = fc.oneof(
    fc.string(),
    fc.json(),
    fc
      .array(crate, { maxLength: 3 })
      .map((crates) => JSON.stringify(metadataOf(crates))),
  );
  await assertOnDisk(
    fc.asyncProperty(answers, async (answer) => {
      await put(join(fixture.root, "stdout"), answer);
      const read = await metadata().catch((error) => error);
      if (read instanceof Error) {
        expect(read).toBeInstanceOf(Failure);
        expect(read.message.length).toBeLessThan(1_000);
      } else {
        const ids = read.packages.map(({ id }: { id: string }) => id);
        expect(ids).toEqual(expect.arrayContaining(read.workspace_members));
      }
      kinds.add(read instanceof Error ? "error" : "metadata");
    }),
    {
      numRuns: 50,
      examples: [["{}"], [JSON.stringify(metadataOf([toolCrate()]))]],
    },
  );
  expect([...kinds].sort()).toEqual(["error", "metadata"]);
});

test("metadata without its resolved packages is an error that says where", async () => {
  const { resolve: _, ...unresolved } = metadataOf([toolCrate()]);
  await cargoSays(JSON.stringify(unresolved));
  await expect(metadata()).rejects.toThrow(
    `Cargo describes the libraries of ${fixture.tool} in a way the app can't read, at resolve: `,
  );
  await cargoSays("SECRET");
  await expect(metadata()).rejects.toThrow(
    "at the start: Expected JSON. Install a newer Rust toolchain",
  );
  await cargoLists(toolCrate(), { id: "one", at: "/\0" });
  await expect(metadata()).rejects.toThrow(
    "at packages.1.manifest_path: Expected no zero character. ",
  );
});

test("a library's file opens without Cargo, also while a manifest is broken", async () => {
  const file = join(registry("one"), "src/lib.rs");
  await put(file, "pub fn one() {}");
  await cargoLists(toolCrate("one"), { id: "one", at: registry("one") });
  const { ask, read } = await trusted();
  await ask("libraries.list");
  await cargoSays("", "error: half a manifest\n");
  const text = { value: { kind: "text", text: "pub fn one() {}" } };
  expect(await read(file)).toMatchObject(text);
  expect(await read(join(standard(), "core/src/lib.rs"))).toMatchObject({
    value: { kind: "text" },
  });
  await rm(file);
  expect(await read(file)).toEqual({ ok: true, value: { kind: "deleted" } });
  expect(await ask("libraries.list")).toMatchObject({ value: { found: [] } });
  await put(file, "pub fn one() {}");
  expect(await read(file)).toMatchObject(text);
  expect(await runs()).toBe(2);
});

test("a file is of a crate that Cargo keeps or of one in a folder, named as its package", async () => {
  await cargoLists(
    toolCrate("rand@1", "base"),
    { id: "rand@1", at: registry("rand-1") },
    { id: "base", at: fixture.base, source: null },
  );
  await libraries();
  const holderOf = (path: string) =>
    rustSource(unchangingRepository(repository), path);
  const file = { version: "1.0.0", standard: false, file: "src/lib.rs" };
  expect(holderOf(join(registry("rand-1"), "src/lib.rs"))).toEqual({
    ...file,
    name: "rand",
    localPath: null,
  });
  expect(holderOf(join(fixture.base, "src/lib.rs"))).toEqual({
    ...file,
    name: "base",
    localPath: fixture.base,
  });
  expect(holderOf(join(fixture.tool, "src/main.rs"))).toBeNull();
});

test("a file of a repository whose crates were never listed is of none", () => {
  const unlisted = { ...repository, id: "never-listed" };
  const path = join(registry("rand-1"), "src/lib.rs");
  expect(rustSource(unchangingRepository(unlisted), path)).toBeNull();
});

test("a file is of the innermost crate around it, in whatever order Cargo names them", async () => {
  const outer = registry("shared-1");
  const crates = [
    { id: "shared", at: outer },
    { id: "macros", at: join(outer, "macros") },
    { id: "beside", at: `${outer}-macros` },
  ];
  for (const listed of [crates, crates.toReversed()]) {
    await cargoLists(toolCrate("shared", "macros", "beside"), ...listed);
    await libraries();
    const holderOf = (path: string) =>
      rustSource(unchangingRepository(repository), path);
    for (const [path, name, file] of [
      ["shared-1/src/lib.rs", "shared", "src/lib.rs"],
      ["shared-1/macros/src/lib.rs", "macros", "src/lib.rs"],
      ["shared-1/macros-old/lib.rs", "shared", "macros-old/lib.rs"],
      ["shared-1-macros/src/lib.rs", "beside", "src/lib.rs"],
    ] as const) {
      expect(holderOf(registry(path))).toMatchObject({ name, file });
    }
  }
});

test("a file whose crate left the libraries while its usages were looked for says so", async () => {
  await cargoLists(toolCrate("one"), { id: "one", at: registry("one") });
  await libraries();
  await cargoLists(toolCrate("two"), { id: "two", at: registry("two") });
  await libraries();
  const unchanging = unchangingRepository(repository);
  const path = join(registry("one"), "src/lib.rs");
  const document = { path, language: "rust", text: "" } as const;
  await expect(
    factsAbout(
      { repository: unchanging.id, path, document },
      { repository: unchanging, around: [unchanging], caches: fixture.root },
    ),
  ).rejects.toEqual(
    new Failure({
      category: "not-found",
      message: `${path} isn't a file that the libraries of ${fixture.tool} have now. Open the one you need from the list of them.`,
    }),
  );
});

test("nobody is asked for a package around a file that is in no crate", async () => {
  const at = join(fixture.tool, "crates/one");
  await cargoLists(
    { id: "one", at, source: null, member: true },
    {
      id: "user",
      at: fixture.base,
      source: null,
      member: true,
      needs: ["one@1"],
    },
    { id: "one@1", at: registry("one") },
  );
  const unchanging = unchangingRepository(repository);
  const user = unchangingRepository({
    ...repository,
    id: "user",
    path: fixture.base,
  });
  const document = {
    path: join(fixture.tool, "common.rs"),
    language: "rust",
    text: "",
  } as const;
  expect(
    await factsAbout(
      { repository: unchanging.id, path: "common.rs", document },
      {
        repository: unchanging,
        around: [unchanging, user],
        caches: fixture.root,
      },
    ),
  ).toMatchObject({ facts: { links: [] }, problems: [] });
});

test("a library's file is in each version that has it", async () => {
  const at = (version: string) => registry(`rand-${version}`);
  const local = join(fixture.root, "rand");
  await put(join(local, "src/new.rs"));
  await cargoLists(
    toolCrate("rand@1", "rand@2", "rand@3", "rand@4"),
    { id: "rand@4", at: local, source: null, version: "4" },
    ...["1", "2", "3"].map((version) => ({
      id: `rand@${version}`,
      at: at(version),
      version,
    })),
  );
  for (const version of ["1", "3"]) await put(join(at(version), "src/new.rs"));
  await mkdir(at("2"), { recursive: true });
  const wanted = { name: "rand", standard: false };
  const installed = (localPath: string | null) =>
    rustInstalled(unchangingRepository(repository), {
      ...wanted,
      localPath,
      file: "src/new.rs",
    });
  expect(await installed(null)).toEqual([
    { path: join(at("1"), "src/new.rs"), version: "1" },
    { path: join(at("3"), "src/new.rs"), version: "3" },
  ]);
  expect(await installed(local)).toEqual([
    { path: join(local, "src/new.rs"), version: "4" },
  ]);
});

test("a file outside the libraries last listed is looked for once more", async () => {
  const { read } = await trusted();
  const file = join(registry("one"), "src/lib.rs");
  await put(file, "one");
  await cargoLists(toolCrate("one"), { id: "one", at: registry("one") });
  expect(await read(file)).toMatchObject({ value: { text: "one" } });
  const next = join(registry("two"), "src/lib.rs");
  await put(next, "two");
  await cargoLists(toolCrate("two"), { id: "two", at: registry("two") });
  expect(await read(next)).toMatchObject({ value: { text: "two" } });
  expect(await read(file)).toEqual({
    ok: false,
    error: {
      category: "not-found",
      message: `${file} isn't a file that the libraries of ${fixture.tool} have now. Open the one you need from the list of them.`,
    },
  });
  expect(await runs()).toBe(3);
});

test.each<[string, () => Crate[]]>([
  ["a downloaded library", () => [{ id: "one", at: registry("one") }]],
  ["a local one", () => [{ id: "one", at: fixture.base, source: null }]],
  ["the standard library", () => []],
])("a list ends at %s when its request has ended", async (name, crates) => {
  await cargoLists(toolCrate(...crates().map(({ id }) => id)), ...crates());
  if (name !== "the standard library") await rustcSays("nowhere");
  const ended = AbortSignal.abort(new Error("It has ended."));
  await expect(
    librariesOf(unchangingRepository(repository), ended),
  ).rejects.toThrow("It has ended.");
});

test("the standard library's file isn't gone while rustc doesn't say where it is", async () => {
  const file = join(standard(), "core/src/lib.rs");
  await cargoLists(toolCrate());
  await rustcSays("nowhere");
  const { read, gone } = await trusted();
  expect(await gone(file)).toEqual({ ok: true, value: [] });
  expect(await read(file)).toMatchObject({
    error: {
      category: "unavailable",
      message: expect.stringContaining("rustc doesn't say where"),
    },
  });
  await rustcSays(`${sysroot()}\\n`);
  await rm(standard(), { recursive: true });
  expect(await gone(file)).toMatchObject({ value: [{ path: file }] });
});

test("a crate's file isn't gone while the folder around the crate can't be opened", async () => {
  const file = join(registry("one"), "src/lib.rs");
  await put(file);
  const around = dirname(registry("one"));
  await cargoLists(toolCrate("one"), { id: "one", at: registry("one") });
  const { read, gone } = await trusted();
  await chmod(around, 0);
  onTestFinished(() => chmod(around, 0o755).catch(() => {}));
  expect(await gone(file)).toEqual({ ok: true, value: [] });
  await chmod(around, 0o755);
  expect(await read(file)).toMatchObject({ ok: true });
  await cargoLists(toolCrate());
  await read(join(fixture.root, "another"));
  expect(await gone(file)).toMatchObject({ value: [{ path: file }] });
});

const outside = {
  ok: false,
  error: {
    message: expect.stringContaining("outside the workspace's repositories"),
  },
};

test("only files in the libraries' own folders open", async () => {
  const secret = join(fixture.root, "secret");
  await put(secret, "secret");
  await put(join(registry("one"), "Cargo.toml"));
  await symlink(secret, join(registry("one"), "link"));
  await cargoLists(toolCrate("one"), { id: "one", at: registry("one") });
  const { ask, read } = await trusted();
  expect(await read(secret)).toMatchObject(outside);
  expect(await read(join(registry("one"), "link"))).toMatchObject(outside);
  await cargoSays("", "error: half a manifest\n");
  expect(await read(secret)).toMatchObject({
    error: { message: expect.stringContaining("Cargo can't list") },
  });
  const file = join(registry("one"), "Cargo.toml");
  expect(await read(file)).toMatchObject({ ok: true });
  // Locating ends trust, also when it is at the same folder.
  await ask("workspace.locate");
  expect(await read(file)).toMatchObject(outside);
});

/** Makes a home folder with a secret in it, for the app and what it runs. */
async function homeAt(home: string): Promise<string> {
  await put(join(home, "secret"), "secret");
  vi.stubEnv("HOME", home);
  return home;
}

const takesInHome = (root: string) =>
  `${root} takes in your whole home folder, so the app doesn't list it as a library. Keep the library in a folder of its own, and correct the path that leads to it.`;

type Place = [string, (home: string) => string];
const places: Place[] = [
  ["the home folder", (home) => home],
  ["a folder around it", (home) => dirname(home)],
  ["the top folder", () => "/"],
];
/** macOS has more paths to a folder, which stay as they are without links. */
const placesOnMac: Place[] = [
  ["the volume macOS keeps it on", () => "/System/Volumes/Data"],
  ["its path on that volume", (home) => `/System/Volumes/Data${home}`],
  ["its path that follows no link", (home) => `/.nofollow${home}`],
  [
    "such a path of a folder around it",
    (home) => `/.nofollow/System/Volumes/Data${dirname(home)}`,
  ],
  ["the top folder, following no link", () => "/.nofollow"],
];

test.each([...places, ...(process.platform === "darwin" ? placesOnMac : [])])(
  "a library at %s is a problem, and opens no file",
  async (_name, at) => {
    const home = await homeAt(join(fixture.root, "users/me"));
    await cargoLists(
      toolCrate("wide", "two"),
      { id: "wide", at: at(home), source: null },
      { id: "two", at: registry("two") },
    );
    const { ask, read } = await trusted();
    expect(await ask("libraries.list")).toMatchObject({
      value: {
        found: [{ name: "two" }, { name: "Rust" }],
        problems: [
          { message: `wide 1.0.0 isn't listed: ${takesInHome(at(home))}` },
        ],
      },
    });
    for (const path of [join(at(home), "secret"), join(home, "secret")]) {
      expect(await read(path)).toMatchObject(outside);
    }
  },
);

test("a link can't pass the home folder off as a library", async () => {
  const home = await homeAt(join(fixture.root, "users/me"));
  const link = registry("link");
  await mkdir(dirname(link), { recursive: true });
  await symlink(home, link);
  await rm(standard(), { recursive: true });
  await symlink(dirname(home), standard());
  await cargoLists(toolCrate("link"), { id: "link", at: link });
  const { ask, read } = await trusted();
  expect(await ask("libraries.list")).toMatchObject({
    value: {
      found: [],
      problems: [
        {
          message: `Rust 1.99.0 isn't listed (and 1 more): ${takesInHome(dirname(home))}`,
        },
      ],
    },
  });
  for (const path of [
    join(link, "secret"),
    join(standard(), "me/secret"),
    join(home, "secret"),
  ]) {
    expect(await read(path)).not.toMatchObject({ ok: true });
  }
});

test.each(["", "users/me", "/no/such/home", tmpdir()])(
  "with HOME set to %j, the account's home folder is no library",
  async (value) => {
    const homedir = await homeAt(join(fixture.root, "users/me"));
    vi.stubEnv("HOME", value);
    const account = { ...userInfo(), homedir };
    vi.mocked(userInfo).mockReturnValue(account);
    onTestFinished(() => void vi.mocked(userInfo).mockReset());
    await cargoLists(toolCrate("wide"), { id: "wide", at: homedir });
    const { ask, read } = await trusted();
    expect(await ask("libraries.list")).toMatchObject({
      value: {
        found: [{ name: "Rust" }],
        problems: [
          { message: `wide 1.0.0 isn't listed: ${takesInHome(homedir)}` },
        ],
      },
    });
    expect(await read(join(homedir, "secret"))).toMatchObject(outside);
  },
);

test("a folder whose links can't be followed isn't a library", async () => {
  const secret = join(fixture.root, "secret");
  await put(secret, "secret");
  const root = registry("one");
  await put(join(root, "Cargo.toml"));
  await symlink(secret, join(root, "link"));
  // So it is on macOS for a folder's path by its number, below `/.vol`.
  const { realpath: actual } =
    await vi.importActual<typeof fsPromises>("node:fs/promises");
  vi.mocked(realpath).mockImplementation((async (
    path: string,
    encoding: "buffer",
  ) => {
    if (!String(path).startsWith(root)) return actual(path, encoding);
    throw Object.assign(new Error("no such file"), { code: "ENOENT" });
  }) as typeof realpath);
  onTestFinished(() => void vi.mocked(realpath).mockReset());
  await cargoLists(toolCrate("one"), { id: "one", at: root });
  const { ask, read } = await trusted();
  expect(await ask("libraries.list")).toMatchObject({
    value: {
      found: [{ name: "Rust" }],
      problems: [
        {
          message: `one 1.0.0 isn't listed: ${root} has no path without symbolic links, so the app can't tell what its files lead to. Name the library by the usual path of its folder.`,
        },
      ],
    },
  });
  expect(await read(join(root, "link"))).not.toMatchObject({ ok: true });
});

test.runIf(process.platform === "darwin")(
  "a library named by its folder's number opens no file",
  async () => {
    const secret = join(fixture.root, "secret");
    await put(secret, "secret");
    await put(join(registry("one"), "Cargo.toml"));
    await symlink(secret, join(registry("one"), "link"));
    const { dev, ino } = await stat(registry("one"), { bigint: true });
    const root = `/.vol/${dev}/${ino}`;
    await cargoLists(toolCrate("one"), { id: "one", at: root });
    const { ask, read } = await trusted();
    expect(await ask("libraries.list")).toMatchObject({
      value: { found: [{ name: "Rust" }] },
    });
    expect(await read(join(root, "link"))).not.toMatchObject({ ok: true });
  },
);

test("libraries in the home folder and beside it are listed", async () => {
  const home = await homeAt(join(fixture.root, "users/me"));
  const crates = [join(home, "one"), `${home}-too/two`].map((at) => ({
    id: basename(at),
    at,
    source: null,
  }));
  for (const { at } of crates) await put(join(at, "Cargo.toml"));
  await cargoLists(toolCrate("one", "two"), ...crates);
  expect(await libraries()).toMatchObject({
    found: [{ files: ["Cargo.toml"] }, { files: ["Cargo.toml"] }, {}],
    problems: [],
  });
});

test("a workspace may take in the home folder, and its own package not", async () => {
  await homeAt(fixture.root);
  const crates = [
    toolCrate("base", "around"),
    { id: "base", at: fixture.base, source: null, member: true },
    { id: "around", at: fixture.root, source: null, member: true },
  ];
  await cargoSays(JSON.stringify(metadataOf(crates)));
  expect(await libraries()).toMatchObject({
    found: [{ name: "base" }, { name: "Rust" }],
    problems: [
      { message: `around 1.0.0 isn't listed: ${takesInHome(fixture.root)}` },
    ],
  });
});

test("a problem of one language doesn't hold back the other's files", async () => {
  await put(join(fixture.tool, "pyproject.toml"));
  await put(join(fixture.tool, ".venv/pyvenv.cfg/not-a-file"));
  const file = join(registry("one"), "src/lib.rs");
  await put(file, "one");
  await cargoLists(toolCrate("one"), { id: "one", at: registry("one") });
  const { read } = await trusted();
  expect(await read(file)).toMatchObject({ value: { text: "one" } });
  expect(await read("/etc/hosts")).toMatchObject({
    error: { message: expect.stringContaining("pyvenv.cfg") },
  });
});
