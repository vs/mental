import { execFile } from "node:child_process";
import {
  appendFile,
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import {
  beforeAll,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { dispatch } from "../desktop/dispatch.ts";
import { desktopHandlers } from "../desktop/handlers.ts";
import { watchRepository } from "../desktop/files/watch.ts";
import { Settings } from "../desktop/settings.ts";
import { WorkspaceStore } from "../desktop/workspaces.ts";
import type { Found, Payload, Place, Reply, Result } from "../host/contract.ts";
import { tools } from "../scripts/tools.ts";
import { type Fixture, makeFixture } from "./support/fixture.ts";
import { REAL_SYSTEM_MS } from "./support/limits.ts";
import { standInServer } from "./support/servers.ts";
import { standInWindows } from "./support/stand-in-windows.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

vi.mock("../desktop/files/watch.ts", { spy: true });

const RUST_ANALYZER = join(
  import.meta.dirname,
  `../node_modules/.cache/mental/rust-analyzer-${tools["rust-analyzer"]?.version}/rust-analyzer`,
);
const PACKAGES = ".venv/lib/python3.13/site-packages";

let fixture: Fixture;
/** First on the `PATH`, which the app reads only once. */
let programs: string;

beforeAll(async () => {
  programs = await mkdtemp(join(tmpdir(), "mental-programs-"));
  return () => rm(programs, { recursive: true });
});

async function prepare(folder?: string): Promise<void> {
  fixture = await makeFixture(folder);
  const { remove, root } = fixture;
  onTestFinished(() => {
    vi.unstubAllEnvs();
    return remove();
  });
  vi.stubEnv("SHELL", "/usr/bin/false");
  vi.stubEnv("PATH", `${programs}:${process.env.PATH}`);
  vi.stubEnv("CARGO_HOME", join(root, "cargo-home"));
}

beforeEach(() => prepare());

/** Writes a file, with every folder on its way. */
async function write(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

/** Asks the desktop part, and gives the problem of the first server. */
function handlersOf(store: WorkspaceStore) {
  let servers: Payload<"servers.changed"> = [];
  const { handlers, stop } = desktopHandlers(
    store,
    standInWindows({
      send: (event, payload) => {
        if (event === "servers.changed") servers = payload as typeof servers;
      },
    }),
  );
  onTestFinished(stop);
  return {
    ask: (name: string, params: object) => dispatch(handlers, name, params),
    problem: () => servers[0]?.problem,
  };
}

/** The app with these folders linked in one workspace, and trusted. */
async function openApp(
  folders: string[],
  isTrusted = true,
  rustAnalyzer = RUST_ANALYZER,
) {
  const data = join(fixture.root, "data");
  await mkdir(data, { recursive: true });
  await new Settings(data).setRustAnalyzer(rustAnalyzer);
  const store = new WorkspaceStore(data);
  const { id: workspace } = await store.create("Tools");
  const ids = new Map<string, string>();
  for (const folder of folders) {
    const { id } = await store.link(workspace, folder);
    if (isTrusted) await store.trust(id, folder);
    ids.set(folder, id);
  }
  const { ask, problem } = handlersOf(store);

  /** Where a text first is in a file, which is a repository's or a library's. */
  async function at(folder: string, path: string, text: string) {
    const file = isAbsolute(path) ? path : join(folder, path);
    const all = (await readFile(file, "utf8")).replace(/^\uFEFF/, "");
    const index = all.indexOf(text);
    expect(index, `${text} in ${path}`).toBeGreaterThanOrEqual(0);
    const lines = all.slice(0, index).split(/\r\n|\r|\n/);
    return {
      repository: ids.get(folder) as string,
      path,
      line: lines.length - 1,
      column: lines.at(-1)?.length as number,
    };
  }

  /** Asks from a place, and opens each place it gives as the page would. */
  async function jumpFrom(place: Place) {
    const reply = (await ask("navigation.declaration", place)) as Reply<
      Result<"navigation.declaration">
    >;
    if (!reply.ok) return reply;
    for (const { place, installedCopy } of reply.value) {
      for (const each of installedCopy ? [place, installedCopy] : [place]) {
        const { repository, path } = each;
        expect(await ask("files.read", { repository, path })).toMatchObject({
          value: { kind: "text" },
        });
      }
    }
    return reply;
  }

  return {
    ask,
    at,
    store,
    workspace,
    idOf: (folder: string) => ids.get(folder) as string,
    problem,
    jumpFrom,
    jump: async (folder: string, path: string, text: string) =>
      jumpFrom(await at(folder, path, text)),
  };
}

const found = (...values: Found[]) => ({ ok: true, value: values });
const direct = (place: Place): Found => ({
  place,
  matchedByName: false,
  installedCopy: null,
  problem: null,
});
const matched = (place: Place, installedCopy: Place): Found => ({
  place,
  matchedByName: true,
  installedCopy,
  problem: null,
});
const refused = (category: string, message: string) => ({
  ok: false,
  error: { category, message: expect.stringContaining(message) },
});

test("F5 jumps to declarations", async () => {
  const { shared, svcLive, svcCopy, base, tool } = fixture;
  await write(join(svcLive, "unknown.py"), "nowhere()\n");
  const app = await openApp([shared, svcLive, svcCopy, base, tool]);
  const client = await app.at(shared, "src/shared/client.py", "Client:");
  expect(await app.jump(svcLive, "main.py", "Client()")).toEqual(
    found(direct(client)),
  );
  const copy = join(svcCopy, PACKAGES, "shared/client.py");
  expect(await app.jump(svcCopy, "main.py", "Client()")).toEqual(
    found(matched(client, await app.at(svcCopy, copy, "Client:"))),
  );
  const alib = join(svcLive, PACKAGES, "alib/__init__.py");
  expect(await app.jump(svcLive, "main.py", "Alpha()")).toEqual(
    found(direct(await app.at(svcLive, alib, "Alpha:"))),
  );
  expect(await app.jump(tool, "src/main.rs", "greet;")).toEqual(
    found(direct(await app.at(base, "src/lib.rs", "greet("))),
  );
  expect(await app.jump(svcLive, "unknown.py", "nowhere")).toEqual(found());
  // A library's file is answered by the repository it was opened from.
  const blib = join(svcLive, PACKAGES, "blib/__init__.py");
  expect(await app.jump(svcLive, alib, "Beta()")).toEqual(
    found(direct(await app.at(svcLive, blib, "Beta:"))),
  );
});

test("F8 shows the signature on hover", async () => {
  const { shared, svcLive, svcCopy, base, tool } = fixture;
  await write(
    join(shared, "src/shared/typed.py"),
    'def fetch(name: str) -> int:\n    """Fetches it."""\n    return 1\n',
  );
  await write(
    join(svcLive, "typed.py"),
    "from shared.typed import fetch\n\nfetch('a')\n",
  );
  const app = await openApp([shared, svcLive, svcCopy, base, tool]);
  const hover = async (folder: string, path: string, text: string) =>
    app.ask("navigation.hover", await app.at(folder, path, text));
  const says = (text: string) => ({
    ok: true,
    value: expect.stringContaining(text),
  });
  expect(await hover(svcLive, "main.py", "Client()")).toEqual(
    says("class Client"),
  );
  expect(await hover(svcCopy, "main.py", "Client()")).toEqual(
    says("class Client"),
  );
  const fetched = await hover(svcLive, "typed.py", "fetch('a')");
  expect(fetched).toEqual(says("def fetch(name: str) -> int"));
  expect(fetched).toEqual(says("Fetches it."));
  const greeted = await hover(tool, "src/main.rs", "greet;");
  expect(greeted).toEqual(says("pub fn greet"));
  for (const shown of [fetched, greeted]) {
    expect(shown).not.toEqual(says("```"));
  }
  expect(await hover(svcLive, "typed.py", "\nfetch")).toEqual({
    ok: true,
    value: null,
  });
});

test("jumps in a folder whose name needs escaping", async () => {
  await prepare("Mes dépôts");
  const { shared, svcLive, svcCopy, base, tool } = fixture;
  const app = await openApp([shared, svcLive, svcCopy, base, tool]);
  const client = await app.at(shared, "src/shared/client.py", "Client:");
  expect(await app.jump(svcLive, "main.py", "Client()")).toEqual(
    found(direct(client)),
  );
  expect(await app.jump(svcCopy, "main.py", "Client()")).toMatchObject(
    found({
      ...direct(client),
      matchedByName: true,
      installedCopy: expect.anything(),
    }),
  );
  expect(await app.jump(tool, "src/main.rs", "greet;")).toEqual(
    found(direct(await app.at(base, "src/lib.rs", "greet("))),
  );
});

test("counts columns after an emoji", async () => {
  const { shared, svcLive, base, tool } = fixture;
  await write(
    join(svcLive, "emoji.py"),
    'def one(name): return name\nprint("🎉🎉", one("a")); "🎉"; two = 2; print(two)\n',
  );
  await appendFile(
    join(tool, "src/main.rs"),
    'fn after() { let _ = ("🎉🎉", greet("a")); }\n',
  );
  await writeFile(
    join(base, "src/lib.rs"),
    "/* 🎉 */ pub fn greet(name: &str) -> (String,) { (name.to_owned(),) }\n",
  );
  const app = await openApp([shared, svcLive, base, tool]);
  expect(await app.jump(svcLive, "emoji.py", 'one("a")')).toEqual(
    found(direct(await app.at(svcLive, "emoji.py", "one"))),
  );
  expect(await app.jump(svcLive, "emoji.py", "two)")).toEqual(
    found(direct(await app.at(svcLive, "emoji.py", "two ="))),
  );
  expect(await app.jump(tool, "src/main.rs", 'greet("a")')).toEqual(
    found(direct(await app.at(base, "src/lib.rs", "greet("))),
  );
});

test("jumps to the new line after a change on disk", async () => {
  const { shared, svcLive, base, tool } = fixture;
  const app = await openApp([shared, svcLive, base, tool]);
  const cases = [
    [
      svcLive,
      "main.py",
      "Client()",
      shared,
      "src/shared/client.py",
      "Client:",
      "#\n",
    ],
    [tool, "src/main.rs", "greet;", base, "src/lib.rs", "greet(", "//\n"],
  ] as const;
  for (const [from, path, name, to, target, declared, line] of cases) {
    for (let changes = 0; changes < 3; changes += 1) {
      expect(await app.jump(from, path, name)).toEqual(
        found(direct(await app.at(to, target, declared))),
      );
      for (const file of [join(from, path), join(to, target)]) {
        await writeFile(file, `${line}${await readFile(file, "utf8")}`);
      }
    }
  }
});

/** What the system tells the watch of a folder, which can take it minutes. */
function reportChange(folder: string, path: string): void {
  const watch = vi
    .mocked(watchRepository)
    .mock.calls.findLast(([watched]) => watched === folder);
  watch?.[1]([path]);
}

describe("a file the server hasn't open", () => {
  test.each([
    [
      "Python",
      {
        from: "svcLive",
        path: "late.py",
        use: "from shared.late import late\nlate()\n",
      },
      { to: "shared", target: "src/shared/late.py", text: "def late(): ...\n" },
      ["late\nlate()"],
    ],
    [
      "Rust",
      {
        from: "tool",
        path: "src/main.rs",
        use: "mod late;\nfn main() { late::late(); }\n",
      },
      { to: "tool", target: "src/late.rs", text: "pub fn late() {}\n" },
      [],
    ],
  ] as const)(
    "in %s is known once it is added, and once it is deleted",
    async (_, { from, path, use }, { to, target, text }, left) => {
      const [user, holder] = [fixture[from], fixture[to]];
      await write(join(user, path), use);
      const app = await openApp([...new Set([user, holder, fixture.base])]);
      await app.ask("files.list", { repository: app.idOf(user) });
      await app.ask("links.list", { workspace: app.workspace });
      const jump = () => app.jump(user, path, "late()");
      expect((await jump()).ok).toBe(true);
      const file = join(holder, target);
      await writeFile(file, text);
      reportChange(holder, target);
      const declared = found(direct(await app.at(holder, target, "late(")));
      await vi.waitFor(async () => expect(await jump()).toEqual(declared), {
        timeout: 10_000,
      });
      await rm(file);
      const places = left.map((each) => app.at(user, path, each));
      expect(await jump()).toEqual(
        found(...(await Promise.all(places)).map(direct)),
      );
    },
  );
});

test("rust-analyzer is told of a change that the system reports", async () => {
  const { root, tool } = fixture;
  const server = await standInServer(join(root, "server"), [
    {
      statuses: [{ health: "ok", quiescent: true }],
      answers: { "textDocument/definition": [] },
    },
  ]);
  const app = await openApp([tool], true, server.program);
  await app.ask("files.list", { repository: app.idOf(tool) });
  expect(await app.jump(tool, "src/main.rs", "greet;")).toEqual(found());
  reportChange(tool, "src/main.rs");
  const { href } = pathToFileURL(join(tool, "src/main.rs"));
  await vi.waitFor(async () =>
    expect(await server.received()).toContainEqual(
      expect.objectContaining({
        method: "workspace/didChangeWatchedFiles",
        params: { changes: [{ uri: href, type: 2 }] },
      }),
    ),
  );
});

test.each([
  ["CRLF", "\r\n"],
  ["a lone CR", "\r"],
])("lines that end with %s are counted as the page does", async (_, end) => {
  const { svcLive, base, tool } = fixture;
  const text = ["\uFEFFdef one(): ...", "", "def two(): one()", "two(); one()"];
  await write(join(svcLive, "ends.py"), text.join(end));
  await write(
    join(base, "src/lib.rs"),
    ["\uFEFFpub fn first() {}", "", "pub fn greet() { first() }"].join(end),
  );
  await write(
    join(tool, "src/main.rs"),
    ["\uFEFFfn main() { base::first(); }", "fn b() { base::greet(); }"].join(
      end,
    ),
  );
  const app = await openApp([svcLive, base, tool]);
  const cases = [
    [svcLive, "ends.py", `one()${end}two`, svcLive, "ends.py", "one"],
    [svcLive, "ends.py", "two();", svcLive, "ends.py", "two"],
    [tool, "src/main.rs", "first()", base, "src/lib.rs", "first"],
    [tool, "src/main.rs", "greet()", base, "src/lib.rs", "greet"],
  ] as const;
  for (const [from, path, name, to, target, declared] of cases) {
    expect(await app.jump(from, path, name)).toEqual(
      found(direct(await app.at(to, target, declared))),
    );
  }
});

describe("a place the page can't mean", () => {
  test.each([
    ["../shared/pyproject.toml", 0, 0, ["validation", "is outside the linked"]],
    ["/etc/hosts", 0, 0, ["validation", "is outside the linked"]],
    ["gone.py", 0, 0, ["not-found", "gone.py is gone"]],
    ["large.py", 0, 0, ["validation", "is too large"]],
    ["bytes.py", 0, 0, ["validation", "isn't text"]],
    ["notes.md", 0, 0, ["validation", "Python and Rust files only"]],
    ["main.py", 99, 0, ["validation", "has no line 100 with a column 1"]],
    ["main.py", 0, 99, ["validation", "has no line 1 with a column 100"]],
  ] as const)(
    "%s at %i:%i is refused: %j",
    async (path, line, column, [category, message]) => {
      const { svcLive } = fixture;
      await writeFile(join(svcLive, "large.py"), "#".repeat(20_000_001));
      await writeFile(join(svcLive, "bytes.py"), "a\0b");
      await writeFile(join(svcLive, "notes.md"), "Client\n");
      const app = await openApp([svcLive]);
      const place = { repository: app.idOf(svcLive), path, line, column };
      expect(await app.jumpFrom(place)).toEqual(refused(category, message));
      expect(await app.ask("navigation.hover", place)).toEqual(
        refused(category, message),
      );
    },
  );

  test("a Rust file of a repository that isn't trusted is refused", async () => {
    const { base, tool } = fixture;
    const app = await openApp([base, tool], false);
    const place = await app.at(tool, "src/main.rs", "greet;");
    const untrusted = refused("check-failed", "only once you trust it");
    expect(await app.jumpFrom(place)).toEqual(untrusted);
    expect(await app.ask("navigation.hover", place)).toEqual(untrusted);
  });
});

test("Python's own names open as library code, and nothing is written at home", async () => {
  const { root, svcLive } = fixture;
  const home = join(root, "home");
  await mkdir(home);
  vi.stubEnv("HOME", home);
  vi.stubEnv("XDG_CACHE_HOME", undefined);
  await write(join(svcLive, "own.py"), "import os\nrepr(os.name)\n");
  const app = await openApp([svcLive]);
  expect(await app.jump(svcLive, "own.py", "repr")).toMatchObject({
    value: [
      {
        place: {
          path: expect.stringMatching(
            /\/data\/cache\/ty\/vendored\/.*\/builtins\.pyi$/,
          ),
        },
      },
    ],
  });
  const os = join(root, "python/lib/python3.13/os.py");
  expect(await app.jump(svcLive, "own.py", "name)")).toEqual(
    found(direct(await app.at(svcLive, os, "name"))),
  );
  expect(await readdir(home)).toEqual([]);
});

const NO_SUM = "0".repeat(64);
const REGISTRY = "registry+https://github.com/rust-lang/crates.io-index";

/** Has Cargo and rust-analyzer find a standard library with a `Vec` only. */
async function installStandardLibrary(crate = ""): Promise<string> {
  const { root } = fixture;
  const sysroot = join(root, "toolchain");
  const library = join(sysroot, "lib/rustlib/src/rust/library");
  const crates = {
    core: [],
    alloc: ["core"],
    std: ["alloc"],
    sysroot: ["std"],
  };
  for (const [name, needs] of Object.entries(crates)) {
    const needed = needs.map((need) => `${need} = { path = "../${need}" }\n`);
    await write(
      join(library, name, "Cargo.toml"),
      `[package]\nname = "${name}"\nversion = "0.0.0"\nedition = "2024"\n\n[dependencies]\n${needed.join("")}${name === "std" ? crate : ""}`,
    );
    await write(join(library, name, "src/lib.rs"), "pub struct Vec;\n");
  }
  await write(
    join(library, "Cargo.toml"),
    `[workspace]\nresolver = "3"\nmembers = ${JSON.stringify(Object.keys(crates))}\n`,
  );
  const { stdout } = await promisify(execFile)("rustc", ["--print", "sysroot"]);
  await symlink(join(stdout.trim(), "bin"), join(sysroot, "bin"));
  const rustc = join(programs, "rustc");
  onTestFinished(() => rm(rustc));
  await write(
    rustc,
    `#!/bin/sh\nPATH="\${PATH#*:}"\n[ "$*" = "--print sysroot" ] && echo '${sysroot}' || exec rustc "$@"\n`,
  );
  await chmod(rustc, 0o755);
  return realpath(library);
}

/** Counts Cargo's runs in a folder, and has them wait until they are let go. */
async function watchCargo(folder: string) {
  const { root } = fixture;
  const [log, hold] = [join(root, "cargo-runs"), join(root, "cargo-waits")];
  const cargo = join(programs, "cargo");
  onTestFinished(() => rm(cargo));
  await write(log, "");
  await write(
    cargo,
    `#!/bin/sh\nPATH="\${PATH#*:}"\nif [ "$(pwd -P)" = '${await realpath(folder)}' ]; then\n  echo run >> '${log}'\n  while [ -e '${hold}' ]; do sleep 0.1; done\nfi\nexec cargo "$@"\n`,
  );
  await chmod(cargo, 0o755);
  return {
    runs: async () => (await readFile(log, "utf8")).split("\n").length - 1,
    hang: async () => {
      await writeFile(hold, "");
      return () => rm(hold);
    },
  };
}

/** Has `tool` use a copy of `base` that Cargo gets from a registry. */
async function installBase(): Promise<string> {
  const { root, base, tool } = fixture;
  const crates = join(root, "crates");
  const copy = join(crates, "base");
  await cp(base, copy, { recursive: true });
  await writeFile(
    join(copy, ".cargo-checksum.json"),
    JSON.stringify({ files: {}, package: NO_SUM }),
  );
  await write(
    join(root, "cargo-home/config.toml"),
    `[source.crates-io]\nreplace-with = "crates"\n[source.crates]\ndirectory = ${JSON.stringify(crates)}\n`,
  );
  const replace = async (file: string, from: string, to: string) => {
    const text = await readFile(join(tool, file), "utf8");
    expect(text).toContain(from);
    await writeFile(join(tool, file), text.replace(from, to));
  };
  await replace("Cargo.toml", '{ path = "../base" }', '"0.1.0"');
  const described = 'name = "base"\nversion = "0.1.0"\n';
  await replace(
    "Cargo.lock",
    described,
    `${described}source = "${REGISTRY}"\nchecksum = "${NO_SUM}"\n`,
  );
  return copy;
}

test("a jump in Rust opens a registry crate and the standard library", async () => {
  const { tool } = fixture;
  const copy = await installBase();
  const library = await installStandardLibrary();
  await write(
    join(tool, "src/main.rs"),
    'fn main() { base::greet("a"); let _ = std::Vec; }\n',
  );
  const app = await openApp([tool]);
  const lib = join(copy, "src/lib.rs");
  expect(await app.jump(tool, "src/main.rs", "greet")).toEqual(
    found(direct(await app.at(tool, lib, "greet("))),
  );
  expect(await app.jump(tool, "src/main.rs", "Vec")).toEqual(
    found(direct(await app.at(tool, join(library, "std/src/lib.rs"), "Vec"))),
  );
  expect(app.problem()).toBeNull();
});

test("a standard library whose crates aren't downloaded says what downloads them", async () => {
  const { base, tool } = fixture;
  await installStandardLibrary('itoa = "1"\n');
  const app = await openApp([base, tool]);
  expect(await app.jump(tool, "src/main.rs", "greet;")).toEqual(
    found(direct(await app.at(base, "src/lib.rs", "greet("))),
  );
  expect(app.problem()).toMatchObject({
    message: expect.stringContaining(tool),
    command: expect.stringContaining("cargo fetch --locked --manifest-path"),
  });
});

describe("a registry's copy of a linked crate", () => {
  test("opens the linked one", async () => {
    const { base, tool } = fixture;
    const copy = await installBase();
    const lib = join(base, "src/lib.rs");
    await writeFile(lib, `// Newer.\n${await readFile(lib, "utf8")}`);
    const app = await openApp([base, tool]);
    expect(await app.jump(tool, "src/main.rs", "greet;")).toEqual(
      found(
        matched(
          await app.at(base, "src/lib.rs", "greet("),
          await app.at(tool, join(copy, "src/lib.rs"), "greet("),
        ),
      ),
    );
  });

  test("opens itself when the crate of its name isn't linked", async () => {
    const { root, tool } = fixture;
    const other = join(root, "other");
    await cp(tool, other, { recursive: true });
    const copy = await installBase();
    const app = await openApp([tool, other]);
    const lib = join(copy, "src/lib.rs");
    expect(await app.jump(tool, "src/main.rs", "greet;")).toEqual(
      found(direct(await app.at(tool, lib, "greet("))),
    );
  });

  test("opens itself, without Cargo, if the linked one isn't trusted", async () => {
    const { base, tool } = fixture;
    const copy = await installBase();
    // Cargo would fail in it, and the jump say so.
    await writeFile(join(base, "Cargo.toml"), "[package\n");
    const app = await openApp([tool]);
    await app.store.link(app.workspace, base);
    const lib = join(copy, "src/lib.rs");
    expect(await app.jump(tool, "src/main.rs", "greet;")).toEqual(
      found(direct(await app.at(tool, lib, "greet("))),
    );
  });
});

describe("in a repository with both languages", () => {
  test("the file says which one answers", async () => {
    const { base, tool } = fixture;
    await write(
      join(tool, "pyproject.toml"),
      '[project]\nname = "tool"\nversion = "1"\n',
    );
    await write(join(tool, "greet.py"), "def greet(): ...\ngreet()\n");
    const app = await openApp([base, tool]);
    expect(await app.jump(tool, "greet.py", "greet()\n")).toEqual(
      found(direct(await app.at(tool, "greet.py", "greet"))),
    );
    expect(await app.jump(tool, "src/main.rs", "greet;")).toEqual(
      found(direct(await app.at(base, "src/lib.rs", "greet("))),
    );
  });
});

/** The module of the copy and of the linked repository, and what uses it. */
async function copied(
  copy: string,
  linked: string,
  use: string,
  module = "src/shared/client.py",
) {
  const { shared, svcCopy } = fixture;
  const inCopy = join(svcCopy, PACKAGES, "shared/client.py");
  await writeFile(inCopy, copy);
  await rm(join(shared, "src"), { recursive: true });
  await write(join(shared, module), linked);
  await write(join(svcCopy, "use.py"), use);
  const app = await openApp([shared, svcCopy]);
  return {
    app,
    inCopy: (text: string) => app.at(svcCopy, inCopy, text),
    inLinked: (text: string) => app.at(shared, module, text),
    jump: (text: string) => app.jump(svcCopy, "use.py", text),
  };
}

const METHOD = "class Client:\n    def fetch(self): ...\n";
const USES_METHOD = "from shared.client import Client\nClient().fetch()\n";

describe("a declaration in an installed copy", () => {
  test.each([
    ["src/shared/client.py"],
    ["shared/client.py"],
    ["src/shared/client/__init__.py"],
  ])("opens the method of the same class in %s", async (module) => {
    const { jump, inCopy, inLinked } = await copied(
      METHOD,
      `def fetch(): ...\n\n\n${METHOD}`,
      USES_METHOD,
      module,
    );
    const place = await inLinked("fetch(self)");
    expect(await jump("fetch()")).toEqual(
      found(matched(place, await inCopy("fetch"))),
    );
  });

  test.each([
    [
      "the class",
      "class Other:\n    def fetch(self): ...\n",
      "src/shared/client.py",
    ],
    ["the module", METHOD, "src/shared/other.py"],
  ])(
    "opens the copy without %s in the linked repository",
    async (_, linked, module) => {
      const { jump, inCopy } = await copied(
        METHOD,
        linked,
        USES_METHOD,
        module,
      );
      expect(await jump("fetch()")).toEqual(
        found(direct(await inCopy("fetch"))),
      );
    },
  );
});

describe("in an installed copy", () => {
  test("opens the module for a module", async () => {
    const { jump, inCopy, inLinked } = await copied(
      METHOD,
      `# Newer.\n${METHOD}`,
      "import shared.client\n",
    );
    expect(await jump("client")).toEqual(
      found(matched(await inLinked("# Newer"), await inCopy("class"))),
    );
  });

  test("opens the declaration behind a name that `__init__.py` gives again", async () => {
    const { shared, svcCopy } = fixture;
    const { jump, inCopy, inLinked } = await copied(
      METHOD,
      `# Newer.\n${METHOD}`,
      "from shared import Client\n",
    );
    const again = "from .client import Client as Client\n";
    await write(join(svcCopy, PACKAGES, "shared/__init__.py"), again);
    await write(join(shared, "src/shared/__init__.py"), again);
    expect(await jump("Client")).toEqual(
      found(matched(await inLinked("Client:"), await inCopy("Client:"))),
    );
  });

  test("is one place for overloads, and is found inside a function", async () => {
    const text =
      "from typing import overload\n@overload\ndef get(a: int) -> int: ...\n@overload\ndef get(a: str) -> str: ...\ndef get(a): return a\ndef outer():\n    def inner(): ...\n    inner()\n";
    const { app, jump, inCopy, inLinked } = await copied(
      text,
      `# Newer.\n${text}`,
      "from shared.client import get\nget\n",
    );
    const reply = await jump("get\n");
    expect(reply).toMatchObject({
      value: [{ place: await inLinked("get(a: int)") }],
    });
    const inner = await inCopy("inner()\n");
    expect(await app.jumpFrom(inner)).toEqual(
      found(matched(await inLinked("inner():"), await inCopy("inner():"))),
    );
  });
});

describe("an installed copy's module", () => {
  test.each([
    ["shared/__init__.py", "src/shared.py", "shared"],
    ["shared/client.pyi", "src/shared/client.pyi", "shared.client"],
  ])("%s is found as %s", async (inPackages, module, name) => {
    const { shared, svcCopy } = fixture;
    const copy = join(svcCopy, PACKAGES, inPackages);
    await rm(join(svcCopy, PACKAGES, "shared/client.py"));
    await writeFile(copy, METHOD);
    await appendFile(
      join(svcCopy, PACKAGES, "shared-1.0.0.dist-info/RECORD"),
      `${inPackages},,\n`,
    );
    await rm(join(shared, "src"), { recursive: true });
    await write(join(shared, module), `# Newer.\n${METHOD}`);
    await write(join(svcCopy, "use.py"), `from ${name} import Client\n`);
    const app = await openApp([shared, svcCopy]);
    expect(await app.jump(svcCopy, "use.py", "Client")).toEqual(
      found(
        matched(
          await app.at(shared, module, "Client:"),
          await app.at(svcCopy, copy, "Client:"),
        ),
      ),
    );
  });

  test("that isn't text in the linked repository opens the copy and says so", async () => {
    const { jump, inCopy } = await copied(METHOD, "a\0b", USES_METHOD);
    expect(await jump("fetch()")).toEqual(
      found({
        ...direct(await inCopy("fetch")),
        problem: expect.stringContaining("isn't text"),
      }),
    );
  });

  test.each([[""], ["# Newer.\n"]])(
    "opens the copy for a parameter, which has no qualified name, after %j",
    async (start) => {
      const text = `${start}def get(key): return key\n`;
      const { app, inCopy } = await copied(text, text, "");
      expect(await app.jumpFrom(await inCopy("key\n"))).toEqual(
        found(direct(await inCopy("key)"))),
      );
    },
  );
});

describe("the repositories of an installed copy", () => {
  test("are the linked ones of its name, and none of another workspace", async () => {
    const { root, shared, svcCopy } = fixture;
    const twin = join(root, "twin");
    const foreign = join(root, "foreign");
    await cp(shared, twin, { recursive: true });
    await cp(shared, foreign, { recursive: true });
    const app = await openApp([shared, twin, svcCopy]);
    const { id: other } = await app.store.create("Other");
    await app.store.link(other, foreign);
    const copy = await app.at(
      svcCopy,
      join(svcCopy, PACKAGES, "shared/client.py"),
      "Client:",
    );
    const place = await app.at(shared, "src/shared/client.py", "Client:");
    expect(await app.jump(svcCopy, "main.py", "Client()")).toEqual(
      found(
        matched(place, copy),
        matched({ ...place, repository: app.idOf(twin) }, copy),
      ),
    );
    await app.store.unlink(app.idOf(shared));
    await app.store.unlink(app.idOf(twin));
    expect(await app.jump(svcCopy, "main.py", "Client()")).toEqual(
      found(direct(copy)),
    );
  });
});

describe("the repository of an installed copy", () => {
  test("is the closest one, when another around it has the package too", async () => {
    const { root, shared, svcCopy } = fixture;
    const outer = join(root, "outer");
    const inner = join(outer, "shared");
    await cp(shared, inner, { recursive: true });
    await writeFile(
      join(outer, "pyproject.toml"),
      '[project]\nname = "outer"\nversion = "1"\n\n[tool.uv.workspace]\nmembers = ["shared"]\n',
    );
    const app = await openApp([outer, inner, svcCopy]);
    expect(await app.jump(svcCopy, "main.py", "Client()")).toMatchObject({
      value: [
        {
          matchedByName: true,
          place: {
            repository: app.idOf(inner),
            path: "src/shared/client.py",
          },
        },
      ],
    });
  });

  test("is only the one it was installed from, if the installer says", async () => {
    const { root, shared, svcCopy } = fixture;
    const twin = join(root, "twin");
    await cp(shared, twin, { recursive: true });
    await writeFile(
      join(svcCopy, PACKAGES, "shared-1.0.0.dist-info/direct_url.json"),
      JSON.stringify({ url: pathToFileURL(twin).href, dir_info: {} }),
    );
    const app = await openApp([shared, twin, svcCopy]);
    expect(await app.jump(svcCopy, "main.py", "Client()")).toMatchObject({
      value: [{ matchedByName: true, place: { repository: app.idOf(twin) } }],
    });
  });
});

test("an installed copy opens and says which repository can't be read for its source", async () => {
  const { shared, svcCopy } = fixture;
  const app = await openApp([shared, svcCopy]);
  await writeFile(join(shared, "pyproject.toml"), "[project\n");
  const copy = join(svcCopy, PACKAGES, "shared/client.py");
  expect(await app.jump(svcCopy, "main.py", "Client()")).toEqual(
    found({
      ...direct(await app.at(svcCopy, copy, "Client:")),
      problem: expect.stringContaining(join(shared, "pyproject.toml")),
    }),
  );
});

describe("a jump into a library", () => {
  test("has no problem from a repository that can't be read, of another name", async () => {
    const { root, svcLive } = fixture;
    const other = join(root, "other");
    await write(join(other, "pyproject.toml"), "[project\n");
    const app = await openApp([svcLive, other]);
    const alib = join(svcLive, PACKAGES, "alib/__init__.py");
    expect(await app.jump(svcLive, "main.py", "Alpha()")).toEqual(
      found(direct(await app.at(svcLive, alib, "Alpha:"))),
    );
  });

  test("knows a repository by its names of when the links were last found", async () => {
    const { shared, svcCopy } = fixture;
    await rm(join(shared, "uv.lock"));
    const app = await openApp([shared, svcCopy]);
    const inCopy = join(svcCopy, PACKAGES, "shared/client.py");
    const copy = await app.at(svcCopy, inCopy, "Client:");
    const client = await app.at(shared, "src/shared/client.py", "Client:");
    const jump = () => app.jump(svcCopy, "main.py", "Client()");
    const manifest = join(shared, "pyproject.toml");
    const text = await readFile(manifest, "utf8");
    expect(await jump()).toEqual(found(matched(client, copy)));

    await writeFile(manifest, text.replace('"shared"', '"renamed"'));
    await app.ask("links.list", { workspace: app.workspace });
    expect(await jump()).toEqual(found(direct(copy)));

    await writeFile(manifest, "[project\n");
    await app.ask("links.list", { workspace: app.workspace });
    const problem = expect.stringContaining(manifest);
    expect(await jump()).toEqual(found({ ...direct(copy), problem }));

    await writeFile(manifest, text);
    await app.ask("links.list", { workspace: app.workspace });
    expect(await jump()).toEqual(found(matched(client, copy)));
  });
});

describe("a jump into an installed copy", () => {
  test("finds its repository in the folder it was located in, before the links do", async () => {
    const { root, shared, svcCopy } = fixture;
    const app = await openApp([shared, svcCopy]);
    await app.ask("links.list", { workspace: app.workspace });
    const located = join(root, "located");
    await cp(shared, located, { recursive: true });
    await app.store.locate(app.idOf(shared), located);
    const client = await app.at(shared, "src/shared/client.py", "Client:");
    const copy = join(svcCopy, PACKAGES, "shared/client.py");
    expect(await app.jump(svcCopy, "main.py", "Client()")).toEqual(
      found(matched(client, await app.at(svcCopy, copy, "Client:"))),
    );
  });

  test("finds the package of its language in a repository with both", async () => {
    const { base, shared, svcCopy, tool } = fixture;
    const crate = join(await installBase(), "src/lib.rs");
    await cp(shared, base, { recursive: true });
    const app = await openApp([base, svcCopy, tool]);
    const module = join(svcCopy, PACKAGES, "shared/client.py");
    expect(await app.jump(svcCopy, "main.py", "Client()")).toEqual(
      found(
        matched(
          await app.at(base, "src/shared/client.py", "Client:"),
          await app.at(svcCopy, module, "Client:"),
        ),
      ),
    );
    expect(await app.jump(tool, "src/main.rs", "greet;")).toEqual(
      found(
        matched(
          await app.at(base, "src/lib.rs", "greet("),
          await app.at(tool, crate, "greet("),
        ),
      ),
    );
  });
});

describe("a jump into an installed copy of a repository that can't be read", () => {
  test("names the repository, though its folder writes the name otherwise", async () => {
    const { root, svcCopy } = fixture;
    const folder = join(root, "My_Lib");
    await write(join(folder, "pyproject.toml"), "[project\n");
    const copy = join(svcCopy, PACKAGES, "my_lib/__init__.py");
    await write(copy, METHOD);
    await write(
      join(svcCopy, PACKAGES, "my_lib-1.0.0.dist-info/RECORD"),
      "my_lib/__init__.py,,\n",
    );
    await write(join(svcCopy, "use.py"), "from my_lib import Client\n");
    const app = await openApp([folder, svcCopy]);
    expect(await app.jump(svcCopy, "use.py", "Client")).toEqual(
      found({
        ...direct(await app.at(svcCopy, copy, "Client:")),
        problem: expect.stringContaining(join(folder, "pyproject.toml")),
      }),
    );
  });
});

describe("a jump into a registry crate", () => {
  test("runs no Cargo in another repository once its links were found", async () => {
    const { root, tool } = fixture;
    const other = join(root, "other");
    await cp(tool, other, { recursive: true });
    const copy = await installBase();
    const { hang, runs } = await watchCargo(other);
    const app = await openApp([tool, other]);
    const links = () => app.ask("links.list", { workspace: app.workspace });
    await links();
    expect(await runs()).toBe(1);
    const letGo = await hang();
    const again = links();
    await vi.waitFor(async () => expect(await runs()).toBe(2), {
      timeout: 10_000,
    });
    const lib = join(copy, "src/lib.rs");
    expect(await app.jump(tool, "src/main.rs", "greet;")).toEqual(
      found(direct(await app.at(tool, lib, "greet("))),
    );
    expect(await runs()).toBe(2);
    await letGo();
    await again;
  });
});

describe("the linked source of an installed copy", () => {
  test("is found by name if the folder the installer names isn't linked", async () => {
    const { root, shared, svcCopy } = fixture;
    const unlinked = join(root, "unlinked");
    await cp(shared, unlinked, { recursive: true });
    await writeFile(
      join(svcCopy, PACKAGES, "shared-1.0.0.dist-info/direct_url.json"),
      JSON.stringify({ url: pathToFileURL(unlinked).href, dir_info: {} }),
    );
    const app = await openApp([shared, svcCopy]);
    expect(await app.jump(svcCopy, "main.py", "Client()")).toMatchObject({
      value: [{ matchedByName: true, place: { repository: app.idOf(shared) } }],
    });
  });

  test("is in `src` before a folder of the same name beside it", async () => {
    const { shared } = fixture;
    const beside = join(shared, "shared/client.py");
    const { jump, inCopy, inLinked } = await copied(
      METHOD,
      METHOD,
      USES_METHOD,
    );
    await write(beside, METHOD);
    expect(await jump("fetch()")).toEqual(
      found(matched(await inLinked("fetch"), await inCopy("fetch"))),
    );
  });
});

test("a declaration in a folder that isn't linked says which to link", async () => {
  const { shared, svcLive } = fixture;
  const app = await openApp([svcLive]);
  expect(await app.jump(svcLive, "main.py", "Client()")).toEqual(
    refused("validation", `${join(shared, "src/shared/client.py")} is outside`),
  );
});
