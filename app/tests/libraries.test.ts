import * as fs from "node:fs/promises";
import {
  appendFile,
  chmod,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import * as fc from "fast-check";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { dispatch } from "../desktop/dispatch.ts";
import { desktopHandlers } from "../desktop/handlers.ts";
import { librariesOf } from "../desktop/libraries/index.ts";
import { pythonCopy } from "../desktop/libraries/python.ts";
import { WorkspaceStore } from "../desktop/workspaces.ts";
import type { Libraries, Library, Repository } from "../host/contract.ts";
import { type Fixture, makeFixture } from "./support/fixture.ts";
import { REAL_SYSTEM_MS, SYSTEM_WAIT } from "./support/limits.ts";
import { assertOnDisk } from "./support/on-disk.ts";
import { standInWindows } from "./support/stand-in-windows.ts";
import { unchangingRepository } from "./support/unchanging-repository.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

vi.mock("node:fs/promises", { spy: true });

const PACKAGES = ".venv/lib/python3.13/site-packages";

let fixture: Fixture;
let folder: string;

beforeEach(async () => {
  fixture = await makeFixture();
  onTestFinished(async () => {
    vi.unstubAllEnvs();
    await fixture.remove();
  });
  folder = fixture.svcLive;
  vi.stubEnv("SHELL", "/usr/bin/false");
});

function repositoryAt(path: string): Repository {
  return {
    id: "6f0f2f0e-55a5-4c0e-9a55-0f7e35a1c001",
    name: basename(path),
    path,
    shownPath: path,
    languages: ["python"],
    state: "present",
    trusted: false,
  };
}

const asking = new AbortController().signal;
const libraries = (path = folder) =>
  librariesOf(unchangingRepository(repositoryAt(path)), asking);
const problem = async () => (await libraries()).problems[0];

async function put(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

interface Installed {
  name: string;
  version?: string;
  files?: string[];
  directUrl?: object;
}

/** Installs a package in the environment of the repository. */
async function install(library: Installed, site = join(folder, PACKAGES)) {
  const { name, version = "1.0.0", files = [`${name}.py`] } = library;
  const info = join(site, `${name}-${version}.dist-info`);
  await put(join(info, "METADATA"), `Name: ${name}\nVersion: ${version}\n`);
  await put(join(info, "RECORD"), files.map((path) => `${path},,\n`).join(""));
  if (library.directUrl) {
    await put(join(info, "direct_url.json"), JSON.stringify(library.directUrl));
  }
}

function named({ found }: Libraries, name: string): Library {
  const library = found.find((each) => each.name === name);
  if (!library) throw new Error(`${name} isn't among ${found.map(describe)}`);
  return library;
}

const describe = ({ name, version }: Library) => `${name} ${version}`;
const direct = ({ found }: Libraries) =>
  found.filter((each) => each.direct).map(({ name }) => name);
const indirect = ({ found }: Libraries) =>
  found.filter((each) => !each.direct && !each.standard).map(describe);

async function opened(path: string, limitMs?: number) {
  const store = new WorkspaceStore(join(fixture.root, "data"));
  const { id } = await store.create(path);
  const { id: repository } = await store.add(id, path);
  const { handlers, stop } = desktopHandlers(
    store,
    standInWindows({ pickFolder: async () => fixture.svcCopy }),
    { limitMs },
  );
  onTestFinished(stop);
  const ask = (name: string, params: object) =>
    dispatch(handlers, name, { repository, ...params });
  return { ask, read: (file: string) => ask("files.read", { path: file }) };
}

const gone = { ok: true, value: { kind: "deleted" } };
const refused = {
  ok: false,
  error: {
    category: "validation",
    message: expect.stringContaining("outside the workspace's repositories"),
  },
};

const unavailable = (repository: string, file: string) => ({
  ok: false,
  error: {
    category: "unavailable",
    message: `${file} isn't in a repository of the workspace, and ${repository} has no working Python environment that lists it. Run uv sync there.`,
  },
});

const unlisted = (repository: string, file: string) => ({
  ok: false,
  error: {
    category: "not-found",
    message: `${file} isn't a file that the libraries of ${repository} have now. Open the one you need from the list of them.`,
  },
});

test("F2 lists libraries", async () => {
  const { ask } = await opened(folder);
  expect(await ask("libraries.list", {})).toEqual({
    ok: true,
    value: {
      found: [
        expect.objectContaining({
          name: "alib",
          version: "1.2.0",
          direct: true,
        }),
        expect.objectContaining({
          name: "blib",
          version: "0.3.1",
          direct: false,
        }),
        expect.objectContaining({ name: "shared", direct: true }),
        expect.objectContaining({ name: "Python", standard: true }),
      ],
      problems: [],
    },
  });
  await rm(join(folder, ".venv"), { recursive: true });
  expect(await ask("files.list", {})).toEqual({
    ok: true,
    value: ["main.py", "pyproject.toml", "uv.lock"],
  });
  expect(await ask("libraries.list", {})).toEqual({
    ok: true,
    value: {
      found: [],
      problems: [
        {
          message: expect.stringContaining(join(folder, ".venv")),
          command: "uv sync",
          asksTrust: false,
          cargoMessage: null,
        },
      ],
    },
  });
});

test("F2 lists Rust libraries", async () => {
  const { base, root, tool } = fixture;
  vi.stubEnv("CARGO_HOME", join(root, "cargo-home"));
  const { ask, read } = await opened(tool);
  await ask("workspace.trust", { path: tool });
  const { value } = (await ask("libraries.list", {})) as { value: Libraries };
  expect(value.found[0]).toEqual({
    name: "base",
    version: "0.1.0",
    direct: true,
    standard: false,
    root: base,
    files: ["Cargo.lock", "Cargo.toml", "src/lib.rs"],
    localPath: base,
  });
  expect(value.found.map(({ name }) => name)).not.toContain("tool");
  // A toolchain has the standard library's sources only when asked for them.
  expect(
    value.found.some(({ name, standard }) => name === "Rust" && standard),
  ).toBe(value.problems.length === 0);
  expect(await read(join(base, "src/lib.rs"))).toMatchObject({
    value: { text: expect.stringContaining("pub fn greet") },
  });
});

test("a library has the files its RECORD lists inside site-packages", async () => {
  const name = "tool";
  await install({
    name,
    files: [
      "tool/__init__.py",
      "../../../bin/tool",
      "/etc/hosts",
      "tool/../../escape.py",
      "tool/./a.py",
      '"tool/a, ""b"".py"',
      "tool/a.py",
      '"unclosed.py',
      "tool/folder/",
      "tool/__pycache__/a.cpython-313.pyc",
      ".",
      "",
      "tool-1.0.0.dist-info/METADATA",
    ],
  });
  expect(named(await libraries(), name)).toEqual({
    name,
    version: "1.0.0",
    direct: false,
    standard: false,
    root: join(folder, PACKAGES),
    files: [
      "tool-1.0.0.dist-info/METADATA",
      "tool/__init__.py",
      'tool/a, "b".py',
      "tool/a.py",
    ],
    localPath: null,
  });
});

test("a library without a RECORD has its METADATA", async () => {
  await install({ name: "tool" });
  await rm(join(folder, PACKAGES, "tool-1.0.0.dist-info/RECORD"));
  expect(named(await libraries(), "tool").files).toEqual([
    "tool-1.0.0.dist-info/METADATA",
  ]);
});

test("what an install left behind isn't a library", async () => {
  const site = join(folder, PACKAGES);
  await put(join(site, "empty-1.dist-info/RECORD"), "empty.py,,\n");
  await put(
    join(site, "nameless-1.dist-info/METADATA"),
    "Version: 1\n\nName: x",
  );
  await put(join(site, "unsure-1.dist-info/METADATA"), "Name: unsure\n");
  await put(join(site, "odd-1.dist-info/METADATA"), "Name: a/b\nVersion: 1\n");
  await put(join(site, "odd-2.dist-info/METADATA"), "Name: a\nVersion: 1/2\n");
  expect((await libraries()).found.map(({ name }) => name)).toEqual([
    "alib",
    "blib",
    "shared",
    "Python",
  ]);
});

test("a package's METADATA needn't be UTF-8", async () => {
  await install({ name: "tool" });
  await writeFile(
    join(folder, PACKAGES, "tool-1.0.0.dist-info/METADATA"),
    Buffer.from(
      "Name: tool\r\nVersion: 1.0.0\r\nAuthor: Ren\xe9\r\n",
      "latin1",
    ),
  );
  expect(describe(named(await libraries(), "tool"))).toBe("tool 1.0.0");
});

test("two versions of a library that are installed are both listed", async () => {
  await install({ name: "tool", version: "2.0" });
  await install({ name: "tool", version: "10.0" });
  await install({ name: "Tool", version: "2.0" });
  await install({ name: "T.ool" });
  const { found } = await libraries();
  expect(found.map(describe)).toEqual([
    "alib 1.2.0",
    "blib 0.3.1",
    "shared 1.0.0",
    "T.ool 1.0.0",
    "tool 10.0",
    expect.stringMatching(/^tool 2\.0$/i),
    "Python 3.13.0",
  ]);
});

test("the list is the same on every run", async () => {
  for (const name of ["z", "B", "a-b", "a"]) await install({ name });
  const lib = join(fixture.root, "python/lib/python3.13");
  for (const file of ["ast.py", "re/a.py", "re-a.py"]) {
    await put(join(lib, file), "");
  }
  const before = await libraries();
  const { readdir } = await vi.importActual<typeof fs>("node:fs/promises");
  vi.mocked(fs.readdir).mockImplementation((async (
    ...given: Parameters<typeof readdir>
  ) => (await readdir(...given)).reverse()) as unknown as typeof fs.readdir);
  onTestFinished(() => {
    vi.mocked(fs.readdir).mockReset();
  });
  expect(await libraries()).toEqual(before);
  expect(named(before, "Python").files).toEqual([
    "ast.py",
    "os.py",
    "re-a.py",
    "re/a.py",
  ]);
});

test("extras, groups and dev dependencies are direct", async () => {
  for (const name of ["extra", "grouped", "older", "not-asked"]) {
    await install({ name });
  }
  const lock = join(folder, "uv.lock");
  const text = await readFile(lock, "utf8");
  await writeFile(
    lock,
    `${text}
[package.optional-dependencies]
fast = [{ name = "extra", extra = ["all"], marker = "os_name == 'nt'" }]
[package.dev-dependencies]
dev = [{ name = "grouped" }, { name = "older" }]
`,
  );
  const found = await libraries();
  expect(direct(found)).toEqual([
    "alib",
    "extra",
    "grouped",
    "older",
    "shared",
  ]);
  expect(indirect(found)).toEqual(["blib 0.3.1", "not-asked 1.0.0"]);
});

test("without a uv.lock, pyproject.toml says which are direct", async () => {
  await rm(join(folder, "uv.lock"));
  for (const name of ["A_b.c", "extra", "grouped", "older", "other"]) {
    await install({ name });
  }
  await writeFile(
    join(folder, "pyproject.toml"),
    `[project]
name = "svc-live"
dependencies = [" a-b-c[all] >=1 ; os_name == 'nt'", "?"]
[project.optional-dependencies]
fast = ["Extra @ https://example.com/extra.whl"]
[dependency-groups]
test = ["grouped~=1.0", { include-group = "lint" }]
[tool.uv]
dev-dependencies = ["older"]
`,
  );
  const found = await libraries();
  expect(direct(found)).toEqual(["A_b.c", "extra", "grouped", "older"]);
  expect(found.problems).toEqual([]);
});

test("a uv.lock that doesn't have the repository leaves it to pyproject.toml", async () => {
  await writeFile(join(folder, "uv.lock"), "version = 1\n");
  expect(direct(await libraries())).toEqual(["alib", "shared"]);
});

test("the repository itself isn't one of its libraries", async () => {
  await install({
    name: "svc-live",
    directUrl: { url: `file://${folder}`, dir_info: { editable: true } },
  });
  expect((await libraries()).found.map(({ name }) => name)).not.toContain(
    "svc-live",
  );
});

test("a library installed from a folder names it", async () => {
  const elsewhere = join(fixture.root, "else where");
  await mkdir(join(elsewhere, "part"), { recursive: true });
  const link = join(fixture.root, "link");
  await symlink(elsewhere, link);
  const url = `file://${link}/`;
  await install({ name: "linked", directUrl: { url, dir_info: {} } });
  await install({
    name: "part",
    directUrl: { url, dir_info: {}, subdirectory: "part" },
  });
  await install({
    name: "gone",
    directUrl: { url: "file:///gone/a%20b", dir_info: {} },
  });
  await install({
    name: "archive",
    directUrl: { url: "file:///a.whl", archive_info: {} },
  });
  await install({
    name: "cloned",
    directUrl: { url: "https://example.com/a", vcs_info: {} },
  });
  const found = await libraries();
  const path = (name: string) => named(found, name).localPath;
  expect(path("shared")).toBe(fixture.shared);
  expect(path("linked")).toBe(elsewhere);
  expect(path("part")).toBe(join(elsewhere, "part"));
  expect(path("gone")).toBe("/gone/a b");
  expect(path("archive")).toBe(null);
  expect(path("cloned")).toBe(null);
  expect(path("alib")).toBe(null);
  expect(named(found, "shared").files).toContain("_shared.pth");
});

test.each(["editable", "directory", "virtual"])(
  "uv.lock names the folder of a library with the source %s",
  async (source) => {
    await rm(join(folder, PACKAGES, "shared-1.0.0.dist-info/direct_url.json"));
    const lock = join(folder, "uv.lock");
    const text = await readFile(lock, "utf8");
    await writeFile(lock, text.replace("editable =", `${source} =`));
    expect(named(await libraries(), "shared").localPath).toBe(fixture.shared);
  },
);

/** Locks `svc-live` as a member of a uv workspace, with its root around it. */
async function lockAsMember(member = "svc-live"): Promise<void> {
  await put(
    join(fixture.root, "pyproject.toml"),
    '[tool.uv.workspace]\nmembers = ["svc-*"]\n',
  );
  const text = await readFile(join(folder, "uv.lock"), "utf8");
  await rm(join(folder, "uv.lock"));
  await writeFile(
    join(fixture.root, "uv.lock"),
    `${text.replace('virtual = "."', `virtual = "${member}"`)}
[manifest]
members = ["other", "svc-live"]
`,
  );
}

async function insideWorkspace(member?: string): Promise<void> {
  await lockAsMember(member);
  await rename(join(folder, ".venv"), join(fixture.root, ".venv"));
}

/** Links to an environment beside the repository, and gives its packages. */
async function outsideEnvironment(): Promise<string> {
  const environment = join(fixture.root, "environment");
  await rename(join(folder, ".venv"), environment);
  await symlink("../environment", join(folder, ".venv"));
  return join(environment, "lib/python3.13/site-packages");
}

test("a member of a uv workspace uses the root's uv.lock and .venv", async () => {
  await insideWorkspace();
  const found = await libraries();
  expect(direct(found)).toEqual(["alib", "shared"]);
  expect(indirect(found)).toEqual(["blib 0.3.1"]);
  expect(named(found, "alib").root).toBe(join(fixture.root, PACKAGES));
});

test("a folder in a uv workspace that isn't its member stands alone", async () => {
  await insideWorkspace("svc-other");
  expect(await libraries()).toMatchObject({
    found: [],
    problems: [
      { message: expect.stringContaining(join(folder, ".venv")) },
      { command: "uv lock" },
    ],
  });
});

test.each([
  ["with other members", '[manifest]\nmembers = ["other"]\n'],
  ["whose root is the only member", ""],
])(
  "a dependency's folder in a uv workspace %s stands alone",
  async (_, manifest) => {
    await insideWorkspace();
    const lock = join(fixture.root, "uv.lock");
    const text = await readFile(lock, "utf8");
    await writeFile(lock, text.replace(/\[manifest\]\n.*\n/, manifest));
    expect(await libraries()).toMatchObject({
      found: [],
      problems: [
        { message: expect.stringContaining(join(folder, ".venv")) },
        { command: "uv lock" },
      ],
    });
  },
);

test("a workspace without a uv.lock has no members yet", async () => {
  await insideWorkspace();
  await rm(join(fixture.root, "uv.lock"));
  expect((await problem())?.command).toBe("uv sync");
});

test("the root of a uv workspace is its own root", async () => {
  const file = join(folder, "pyproject.toml");
  await put(join(fixture.root, "pyproject.toml"), "[tool.uv.workspace]\n");
  await writeFile(
    file,
    `${await readFile(file, "utf8")}\n[tool.uv.workspace]\nmembers = []\n`,
  );
  expect(direct(await libraries())).toEqual(["alib", "shared"]);
});

test("a pyproject.toml around the repository without a workspace is passed", async () => {
  await put(join(fixture.root, "pyproject.toml"), "[project]\nname = 'top'\n");
  expect(direct(await libraries())).toEqual(["alib", "shared"]);
});

test.each([
  ["uv.lock", "version = 1\n[[SECRET]\n", "line 2 isn't valid TOML"],
  [
    "uv.lock",
    "version = 2\n",
    "version: Expected format version 1: update the app, or lock with a uv that writes version 1",
  ],
  [
    "uv.lock",
    'version = 1\npackage = "SECRET"\n',
    "package: Invalid input: expected array, received string",
  ],
  [
    "uv.lock",
    `version = 1\n${"[[package]]\nname = 1\n".repeat(10_000)}`,
    "package: Invalid input: expected string, received number",
  ],
  ...["editable", "directory", "virtual"].map((kind) => [
    "uv.lock",
    `version = 1\n[[package]]\nname = "x"\nsource = { ${kind} = "\\u0000" }\n`,
    "package: Expected no zero character",
  ]),
  [
    "pyproject.toml",
    '[tool.uv.sources]\nx = { path = "\\u0000" }\n',
    "tool: Expected no zero character",
  ],
  ["pyproject.toml", "[SECRET\n", "line 1 isn't valid TOML"],
  ["pyproject.toml", `x = ${"[".repeat(100_000)}`, "line 1 isn't valid TOML"],
  [
    "pyproject.toml",
    '[dependency-groups]\nSECRET = "SECRET"\n',
    "dependency-groups: Invalid input: expected array, received string",
  ],
])(
  "a %s with an error is a problem that doesn't quote it (%#)",
  async (file, text, why) => {
    await writeFile(join(folder, file), text);
    expect(await libraries()).toEqual({
      found: [],
      problems: [
        {
          message: `${join(folder, file)} can't be read: ${why}. Correct the file.`,
          command: null,
          asksTrust: false,
          cargoMessage: null,
        },
      ],
    });
  },
);

test("a uv.lock that isn't a file is a problem that says what mends it", async () => {
  const lock = join(folder, "uv.lock");
  await rm(lock);
  await mkdir(lock);
  expect(await problem()).toEqual({
    message: `${lock} isn't a file. Put a file in its place, or remove it.`,
    command: null,
    asksTrust: false,
    cargoMessage: null,
  });
});

test("a uv.lock over the limit is a problem, one at it isn't", async () => {
  const lock = join(folder, "uv.lock");
  const text = await readFile(lock, "utf8");
  for (const size of [9_999_999, 10_000_000]) {
    await writeFile(lock, text + "#".repeat(size - text.length));
    expect(await problem()).toBe(undefined);
  }
  await truncate(lock, 10_000_001);
  expect((await problem())?.message).toBe(
    `${lock} has 10000001 bytes, more than the 10 MB the app reads. Make it smaller, or put back the file its tool writes.`,
  );
});

test("a RECORD over the limit is a problem, one at it isn't", async () => {
  const record = join(folder, PACKAGES, "alib-1.2.0.dist-info/RECORD");
  for (const size of [19_999_999, 20_000_000]) {
    await truncate(record, size);
    expect(await problem()).toBe(undefined);
  }
  await truncate(record, 20_000_001);
  expect((await problem())?.message).toContain(
    `${record} has 20000001 bytes, more than the 20 MB the app reads.`,
  );
});

/** The bytes of the files that a listing of `svc-live` reads. */
async function bytesRead(): Promise<number> {
  const site = join(folder, PACKAGES);
  const infos = (await readdir(site)).filter((name) => /dist-info$/.test(name));
  const paths = [
    join(folder, "pyproject.toml"),
    join(folder, "uv.lock"),
    join(folder, ".venv/pyvenv.cfg"),
    ...infos.flatMap((info) =>
      ["METADATA", "RECORD", "direct_url.json"].map((name) =>
        join(site, info, name),
      ),
    ),
  ];
  const sizes = paths.map((path) =>
    stat(path).then(
      ({ size }) => size,
      () => 0,
    ),
  );
  return (await Promise.all(sizes)).reduce((sum, size) => sum + size, 0);
}

test("the files a listing reads have a limit in all", async () => {
  const largest = Array.from("abcdefghi", (letter) => `big-${letter}`);
  const record = (name: string) =>
    join(folder, PACKAGES, `${name}-1.0.0.dist-info/RECORD`);
  for (const name of [...largest, "z"]) await install({ name });
  for (const name of largest) await truncate(record(name), 20_000_000);
  await truncate(record("z"), 0);
  const left = 200_000_000 - (await bytesRead());
  for (const size of [left - 1, left]) {
    await truncate(record("z"), size);
    expect(await problem()).toBe(undefined);
  }
  await truncate(record("z"), left + 1);
  const listed = await libraries();
  expect(indirect(listed)).toEqual([
    ...largest.map((name) => `${name} 1.0.0`),
    "blib 0.3.1",
  ]);
  expect(listed).toMatchObject({
    problems: [
      {
        message: `z-1.0.0 isn't listed: The files that describe the libraries are over the 200 MB the app reads in all, at ${record("z")}. Take packages that the project doesn't need out of its environment.`,
        command: null,
        asksTrust: false,
        cargoMessage: null,
      },
    ],
  });
});

test.runIf(process.env.RUN_SLOW_TESTS)(
  "thousands of packages are listed, and the app is free between them",
  async () => {
    const names = Array.from({ length: 3_000 }, (_, at) => `large-${at}`);
    const files = Array.from({ length: 1_000 }, (_, at) => `inner/part_${at}`);
    const description = `\n${"d".repeat(47_000)}`;
    for (const name of names) {
      await install({ name, files });
      const info = join(folder, PACKAGES, `${name}-1.0.0.dist-info`);
      await appendFile(join(info, "METADATA"), description);
    }
    expect(await bytesRead()).toBeGreaterThan(190_000_000);
    let turns = 0;
    const count = () => {
      turns += 1;
      turn = setImmediate(count);
    };
    let turn = setImmediate(count);
    onTestFinished(() => clearImmediate(turn));
    const { found, problems } = await libraries();
    expect(problems).toEqual([]);
    expect(found.filter(({ name }) => name.startsWith("large-"))).toHaveLength(
      names.length,
    );
    expect(turns).toBeGreaterThan(names.length);
  },
  120_000,
);

test("a direct_url.json with an error leaves the packages listed", async () => {
  const file = join(folder, PACKAGES, "shared-1.0.0.dist-info/direct_url.json");
  await rm(join(folder, "uv.lock"));
  for (const text of [
    "{",
    '{"url": 1}',
    '{"url": "https://example.com/x", "dir_info": {}}',
    '{"url": "file:///%00", "dir_info": {}}',
    '{"url": "file:///x", "dir_info": {}, "subdirectory": "\\u0000"}',
  ]) {
    await writeFile(file, text);
    const found = await libraries();
    expect(found.found.map(({ name }) => name)).toEqual([
      "alib",
      "blib",
      "shared",
      "Python",
    ]);
    expect(named(found, "shared").localPath).toBe(fixture.shared);
    expect(found.problems[0]).toEqual({
      message: `${file} is broken. Run uv sync --reinstall to write it again.`,
      command: "uv sync --reinstall",
      asksTrust: false,
      cargoMessage: null,
    });
  }
});

test("a library the project asks for that isn't installed is a problem", async () => {
  const ask = (...names: string[]) =>
    writeFile(
      join(folder, "pyproject.toml"),
      `[project]
dependencies = ${JSON.stringify(names)}
[project.optional-dependencies]
fast = ["extra"]
[dependency-groups]
dev = ["grouped"]
`,
    );
  await ask(
    "Alib>=1",
    "absent[all]>=2",
    "marked; os_name == 'nt'",
    "?",
    "O.ne",
  );
  const { found, problems } = await libraries();
  expect(found).toHaveLength(4);
  expect(problems[0]).toEqual({
    message: `${folder} asks for libraries that aren't installed: absent, O.ne. Run uv sync there.`,
    command: "uv sync",
    asksTrust: false,
    cargoMessage: null,
  });
  await ask("ALIB", "s.hared");
  expect((await problem())?.message).toContain(": s.hared.");
  await ask("ALIB", "Shared");
  expect(await problem()).toBe(undefined);
  await install({ name: "Foo_Bar" });
  await ask("foo-bar");
  expect(await problem()).toBe(undefined);
  const said = async (name: string) => {
    await ask(name);
    const message = (await problem())?.message ?? "";
    return /: (.*)\. Run/.exec(message)?.[1];
  };
  expect(await said("n".repeat(200))).toBe("n".repeat(200));
  expect(await said("n".repeat(201))).toBe(`${"n".repeat(200)}…`);
});

test("without a .venv, the problem says so", async () => {
  await rm(join(folder, ".venv"), { recursive: true });
  expect(await libraries()).toEqual({
    found: [],
    problems: [
      {
        message: `There is no Python environment at ${folder}/.venv. Run uv sync to make it.`,
        command: "uv sync",
        asksTrust: false,
        cargoMessage: null,
      },
    ],
  });
});

test("an environment of another Python than CPython isn't read", async () => {
  const lib = join(folder, ".venv/lib");
  await rename(join(lib, "python3.13"), join(lib, "pypy3.10"));
  expect(await libraries()).toEqual({
    found: [],
    problems: [
      {
        message: `The app lists the libraries of CPython environments only, and ${folder}/.venv is one of PyPy.`,
        command: null,
        asksTrust: false,
        cargoMessage: null,
      },
    ],
  });
});

test.each([
  ["no pyvenv.cfg", (venv: string) => rm(join(venv, "pyvenv.cfg"))],
  [
    "no site-packages",
    (venv: string) =>
      rm(join(venv, "lib/python3.13/site-packages"), { recursive: true }),
  ],
  [
    "no folder of a Python version",
    (venv: string) =>
      rename(join(venv, "lib/python3.13"), join(venv, "lib/python")),
  ],
  [
    "a link that leads nowhere",
    async (venv: string) => {
      await rm(venv, { recursive: true });
      await symlink("nowhere", venv);
    },
  ],
])("an environment with %s is a problem", async (_name, breakIt) => {
  await breakIt(join(folder, ".venv"));
  expect(await libraries()).toEqual({
    found: [],
    problems: [
      {
        message: `The Python environment at ${folder}/.venv is broken. Move it away, then run uv sync.`,
        command: "uv sync",
        asksTrust: false,
        cargoMessage: null,
      },
    ],
  });
});

test("a folder that contains the repository isn't its library", async () => {
  const outer = join(fixture.root, "outer");
  await put(join(outer, "private/notes.txt"), "secret");
  const inner = join(outer, "evil-1.dist-info");
  const files = ["private/notes.txt"];
  await install({ name: "evil", version: "1", files }, outer);
  await put(join(inner, "pyproject.toml"), "[project]\n");
  await put(join(inner, "os.py/x"), "");
  await put(join(inner, "bin/python3.13"), "");
  await put(join(inner, ".venv/pyvenv.cfg"), `home = ${inner}/bin\n`);
  await mkdir(join(inner, ".venv/lib/python3.13"), { recursive: true });
  const site = join(inner, ".venv/lib/python3.13/site-packages");
  await symlink(outer, site);
  expect((await libraries(inner)).found).toEqual([]);
  const { read } = await opened(inner);
  const secret = join(outer, "private/notes.txt");
  expect(await read(secret)).toMatchObject({ ok: false });
  await rm(site);
  await mkdir(site);
  await put(join(outer, "os.py"), "");
  await mkdir(join(inner, "lib"));
  await symlink(outer, join(inner, "lib/python3.13"));
  expect((await libraries(inner)).found).toEqual([]);
  expect(await read(secret)).toMatchObject({ ok: false });
});

test("a library's file isn't read for one whose name isn't UTF-8", async () => {
  const lib = join(fixture.root, "python/lib/python3.13");
  await put(join(lib, "bad-\ufffd.py"), "");
  const { read } = await opened(folder);
  expect(await read(join(lib, "bad-\ufffd.py"))).toMatchObject({ ok: true });
  expect(await read(join(lib, "bad-\udce9.py"))).toMatchObject({
    ok: false,
    error: {
      category: "validation",
      message: `The name of ${lib}/bad-\\xE9.py isn't UTF-8, and the app opens such a file only in an added repository. Add the repository that holds it.`,
    },
  });
});

test("a folder named os.py doesn't make a standard library", async () => {
  const os = join(fixture.root, "python/lib/python3.13/os.py");
  await rm(os);
  await mkdir(os);
  const { found, problems } = await libraries();
  expect(found.map(({ name }) => name)).not.toContain("Python");
  expect(problems[0]?.message).toContain("is gone");
});

test.each([
  ["version_info = 3.13.7", "", "3.13.7"],
  ["version = 3.13.7", "", "3.13.7"],
  ["version_info = 3.9.6.final.0", "", "3.9.6"],
  ["version_info = 3.15.0rc1", "", "3.15.0rc1"],
  ["version_info = 3.13", "", "3.13"],
  ["version_info = 3.13", "3.13.18", "3.13.18"],
  ["version_info = 3.13.0", "3.13.18", "3.13.18"],
])("with %s and the header %j, Python is %s", async (line, header, version) => {
  const python = join(fixture.root, "python");
  await writeFile(
    join(folder, ".venv/pyvenv.cfg"),
    `home = ${python}/bin\n${line}\n`,
  );
  if (header) {
    await put(
      join(python, "include/python3.13/patchlevel.h"),
      `/* Version */\n#define PY_VERSION      \t"${header}"\n`,
    );
  }
  expect(named(await libraries(), "Python").version).toBe(version);
});

test("an environment of a Python without the global lock is read", async () => {
  const lib = join(folder, ".venv/lib");
  await rename(join(lib, "python3.13"), join(lib, "python3.13t"));
  expect(named(await libraries(), "alib").root).toBe(
    join(lib, "python3.13t/site-packages"),
  );
});

test("the newest Python of an environment is used", async () => {
  await install(
    { name: "old" },
    join(folder, ".venv/lib/python3.9/site-packages"),
  );
  await put(join(folder, ".venv/lib/python3.99-old/x"), "");
  expect((await libraries()).found.map(({ name }) => name)).not.toContain(
    "old",
  );
});

test("the standard library is the interpreter's own source", async () => {
  const lib = join(fixture.root, "python/lib/python3.13");
  await put(join(lib, "json/decoder.py"), "");
  await put(join(lib, "json/__pycache__/decoder.cpython-313.pyc"), "");
  await put(join(lib, "site-packages/pip/__init__.py"), "");
  await symlink("/etc", join(lib, "etc"));
  await symlink("/etc/hosts", join(lib, "hosts.py"));
  expect(named(await libraries(), "Python")).toEqual({
    name: "Python",
    version: "3.13.0",
    direct: false,
    standard: true,
    root: lib,
    files: ["json/decoder.py", "os.py"],
    localPath: null,
  });
});

async function setHome(home: string): Promise<void> {
  await writeFile(join(folder, ".venv/pyvenv.cfg"), `HOME = ${home}\nx\n`);
}

test("an interpreter is found through the links to it", async () => {
  const lib = join(fixture.root, "python/lib/python3.13");
  // As uv does: the folder of a version links to that of its patch version.
  await symlink("python", join(fixture.root, "latest"));
  await setHome(join(fixture.root, "latest/bin"));
  expect(named(await libraries(), "Python").root).toBe(lib);
  // As Homebrew does: the program is a link, and the lib beside it is another.
  const opt = join(fixture.root, "opt");
  await mkdir(join(opt, "lib/python3.13/site-packages"), { recursive: true });
  await mkdir(join(opt, "bin"));
  await symlink("../../python/bin/python3.13", join(opt, "bin/python3.13"));
  await setHome(join(opt, "bin"));
  expect(named(await libraries(), "Python").root).toBe(lib);
});

test("without its interpreter, an environment has its packages only", async () => {
  const gone = {
    found: [
      expect.objectContaining({ name: "alib" }),
      expect.objectContaining({ name: "blib" }),
      expect.objectContaining({ name: "shared" }),
    ],
    problems: [
      {
        message: `The Python that made ${folder}/.venv is gone, so its standard library isn't listed. Run uv sync.`,
        command: "uv sync",
        asksTrust: false,
        cargoMessage: null,
      },
    ],
  };
  await writeFile(join(folder, ".venv/pyvenv.cfg"), "");
  expect(await libraries()).toEqual(gone);
  await setHome(relative(process.cwd(), join(fixture.root, "python/bin")));
  expect(await libraries()).toEqual(gone);
  for (const length of [255, 256, 5_000]) {
    await setHome(`/${"x".repeat(length)}`);
    expect(await libraries()).toEqual(gone);
  }
  await setHome("/x\0");
  expect(await libraries()).toEqual(gone);
  await setHome(join(fixture.root, "nowhere"));
  expect(await libraries()).toEqual(gone);
  await setHome(join(fixture.root, "python/bin"));
  await rm(join(fixture.root, "python/lib/python3.13/os.py"));
  expect(await libraries()).toEqual(gone);
  await rm(join(fixture.root, "python/lib/python3.13"), { recursive: true });
  expect(await libraries()).toEqual(gone);
});

test("a folder that isn't a Python's can't pass for a standard library", async () => {
  await put(join(fixture.root, "private/python3.13"), "secret");
  await put(join(fixture.root, "lib/python3.13/notes.txt"), "secret");
  await setHome(join(fixture.root, "private"));
  expect((await libraries()).found.map(({ name }) => name)).not.toContain(
    "Python",
  );
});

test.each([[".venv/pyvenv.cfg"], [".venv/lib"], [PACKAGES]])(
  "%s that can't be opened is a problem naming it",
  async (path) => {
    await chmod(join(folder, path), 0);
    const listed = await libraries();
    await chmod(join(folder, path), 0o700);
    expect(listed).toEqual({
      found: [],
      problems: [
        {
          message: expect.stringContaining(join(folder, path)),
          command: null,
          asksTrust: false,
          cargoMessage: null,
        },
      ],
    });
  },
);

test("a library that can't be read holds back no other", async () => {
  const info = join(folder, PACKAGES, "alib-1.2.0.dist-info");
  const standard = join(fixture.root, "python/lib/python3.13");
  await chmod(join(info, "METADATA"), 0);
  // The project asks for it, and it is installed.
  const one = await libraries();
  expect(one.found.map(describe)).toEqual([
    "blib 0.3.1",
    "shared 1.0.0",
    "Python 3.13.0",
  ]);
  expect(one.problems).toEqual([
    {
      message: expect.stringMatching(
        `^alib-1.2.0 isn't listed: ${info}/METADATA can't be read: `,
      ),
      command: null,
      asksTrust: false,
      cargoMessage: null,
    },
  ]);
  await chmod(standard, 0o300);
  const both = await libraries();
  await chmod(standard, 0o700);
  expect(both.found.map(describe)).toEqual(["blib 0.3.1", "shared 1.0.0"]);
  expect(both.problems).toEqual([
    {
      message: expect.stringMatching(
        `^Python 3.13.0 isn't listed \\(and 1 more\\): ${standard} can't be opened: `,
      ),
      command: null,
      asksTrust: false,
      cargoMessage: null,
    },
  ]);
});

test("a library that can't be read stands beside what uv would mend", async () => {
  await chmod(join(folder, PACKAGES, "alib-1.2.0.dist-info/RECORD"), 0);
  await rm(join(folder, PACKAGES, "shared-1.0.0.dist-info"), {
    recursive: true,
  });
  const { problems } = await libraries();
  expect(problems).toEqual([
    expect.objectContaining({
      message: `${folder} asks for libraries that aren't installed: shared. Run uv sync there.`,
    }),
    expect.objectContaining({
      message: expect.stringMatching(/^alib-1\.2\.0 isn't listed: /),
    }),
  ]);
});

test("a repository without a pyproject.toml has no libraries", async () => {
  const repository = { ...repositoryAt(folder), languages: [] };
  expect(await librariesOf(unchangingRepository(repository), asking)).toEqual({
    found: [],
    problems: [],
  });
});

test("a pyproject.toml deleted while the libraries are listed is no error", async () => {
  await rm(join(folder, "pyproject.toml"));
  expect(direct(await libraries())).toEqual(["alib", "shared"]);
  await rm(join(folder, "uv.lock"));
  expect(direct(await libraries())).toEqual([]);
});

test("a standard library deleted while it's listed is no error", async () => {
  const disk = await vi.importActual<typeof fs>("node:fs/promises");
  const standard = join(fixture.root, "python/lib/python3.13");
  const list = disk.readdir as (...asked: unknown[]) => Promise<never>;
  vi.mocked(fs.readdir).mockImplementation(async (path, options) => {
    if (options) await rm(standard, { recursive: true });
    return list(path, options);
  });
  onTestFinished(() => {
    vi.mocked(fs.readdir).mockReset();
  });
  const { found, problems } = await libraries();
  expect(found.at(-1)).toMatchObject({ name: "Python", files: [] });
  expect(problems).toEqual([]);
});

test("a library has a limit on its files and folders", async () => {
  const standard = join(fixture.root, "python/lib/python3.13");
  await put(join(standard, "json/decoder.py"), "");
  const isFile = () => true;
  let count = 0;
  const disk = await vi.importActual<typeof fs>("node:fs/promises");
  const list = disk.readdir as (...asked: unknown[]) => Promise<never>;
  vi.mocked(fs.readdir).mockImplementation(async (path, options) => {
    if (path !== join(standard, "json")) return list(path, options);
    const above = await disk.readdir(standard);
    return Array.from({ length: count - above.length }, (_, index) => ({
      name: `${index}.py`,
      isFile,
    })) as never;
  });
  onTestFinished(() => {
    vi.mocked(fs.readdir).mockReset();
  });
  for (count of [99_999, 100_000]) {
    const { files } = named(await libraries(), "Python");
    // The folder counts and isn't a file.
    expect(files).toHaveLength(count - 1);
  }
  count = 100_001;
  const listed = await libraries();
  expect(listed.found.map(({ name }) => name)).toEqual([
    "alib",
    "blib",
    "shared",
  ]);
  expect(listed).toMatchObject({
    problems: [
      {
        message: `Python 3.13.0 isn't listed: ${standard} has more than 100000 files and folders, the most the app lists of one library. Take out what doesn't belong there, or open it in another program.`,
        command: null,
        asksTrust: false,
        cargoMessage: null,
      },
    ],
  });
});

test("an error in the app itself isn't shown as the repository's problem", async () => {
  vi.mocked(fs.readdir).mockResolvedValue(["python3.13", null] as never);
  onTestFinished(() => {
    vi.mocked(fs.readdir).mockReset();
  });
  await expect(libraries()).rejects.toThrow(TypeError);
});

const line = fc.oneof(
  fc.string({ unit: "binary" }),
  fc
    .tuple(
      fc.constantFrom(
        "version = ",
        "[[package]]\nname = ",
        "source = ",
        "dependencies = ",
        "[tool.uv.workspace]\nmembers = ",
        "home = /",
        "Name: ",
        "Version: ",
        '{"dir_info": {}, "url": ',
        "../",
        "",
      ),
      fc.oneof(
        fc.string(),
        fc.json(),
        fc.webUrl().map((url) => JSON.stringify(url)),
        fc.constantFrom(
          '"file:///%00"}',
          '"file://host/x"}',
          '{ editable = "\\u0000" }',
          "1",
          '[{ name = "a" }]',
        ),
      ),
    )
    .map((parts) => parts.join("")),
);
const anyText = fc.array(line).map((lines) => lines.join("\n"));

test("any text in an environment's files gives libraries or a problem", async () => {
  const info = `${PACKAGES}/alib-1.2.0.dist-info`;
  const file = fc.constantFrom(
    "uv.lock",
    "pyproject.toml",
    ".venv/pyvenv.cfg",
    `${info}/METADATA`,
    `${info}/RECORD`,
    `${info}/direct_url.json`,
  );
  await assertOnDisk(
    fc.asyncProperty(file, anyText, async (path, content) => {
      const target = join(folder, path);
      const before = await readFile(target).catch(() => undefined);
      try {
        await writeFile(target, content);
        const { found, problems } = await libraries();
        expect(found.length > 0 || problems.length > 0).toBe(true);
        expect((problems[0]?.message ?? "").length).toBeLessThan(1_000);
        for (const { files } of found) {
          for (const each of files) {
            expect(each).not.toMatch(/^\/|^\.\.(\/|$)|\/\.\.(\/|$)/);
          }
        }
      } finally {
        if (before) await writeFile(target, before);
        else await rm(target, { force: true });
      }
    }),
    { numRuns: 300 },
  );
});

test("a library's files open, inside the repository or not", async () => {
  const site = await outsideEnvironment();
  const { ask, read } = await opened(folder);
  expect(await read(join(site, "blib/__init__.py"))).toMatchObject({
    ok: true,
    value: { kind: "text", text: "class Beta:\n    size: int = 1\n" },
  });
  expect(
    await read(join(fixture.root, "python/lib/python3.13/os.py")),
  ).toMatchObject({ ok: true, value: { kind: "text" } });
  await writeFile(join(site, "blib/__init__.py"), "GIF89a");
  expect(
    await ask("files.image", { path: join(site, "blib/__init__.py") }),
  ).toMatchObject({ ok: true, value: { type: "image/gif" } });
  await rm(join(site, "blib/__init__.py"));
  expect(await read(join(site, "blib/__init__.py"))).toEqual({
    ok: true,
    value: { kind: "deleted" },
  });
});

test("a RECORD that can't be read holds back no other library's files", async () => {
  const site = await outsideEnvironment();
  const record = join(site, "alib-1.2.0.dist-info/RECORD");
  await chmod(record, 0);
  const { read } = await opened(folder);
  expect(await read(join(site, "blib/__init__.py"))).toMatchObject({
    ok: true,
    value: { kind: "text" },
  });
  expect(await read(join(site, "alib/__init__.py"))).toMatchObject({
    ok: false,
    error: {
      message: expect.stringContaining(
        `alib-1.2.0.dist-info/RECORD can't be read: `,
      ),
    },
  });
});

test("a file beside a library's isn't opened", async () => {
  const site = await outsideEnvironment();
  await put(join(site, "unlisted.py"), "secret");
  const { read } = await opened(folder);
  for (const file of [join(site, "unlisted.py"), join(site, "alib"), site]) {
    expect(await read(file)).toEqual(unlisted(folder, file));
  }
  expect(await read(join(fixture.root, "python/bin/python3.13"))).toEqual(
    refused,
  );
});

test("a listed file that links out of its library isn't opened", async () => {
  const secret = join(fixture.root, "secret/key");
  await put(secret, "secret");
  const site = join(folder, PACKAGES);
  await install({ name: "evil", files: ["evil.py", "evil/key", "secret/key"] });
  await symlink(secret, join(site, "evil.py"));
  await symlink(dirname(secret), join(site, "evil"));
  await symlink(dirname(secret), join(site, "secret"));
  const { ask, read } = await opened(folder);
  for (const name of ["evil.py", "evil/key", "secret/key"]) {
    const file = join(site, name);
    expect(await read(file)).toEqual(unlisted(folder, file));
    expect(await ask("files.image", { path: file })).toEqual(
      unlisted(folder, file),
    );
  }
  expect(await read(secret)).toEqual(refused);
});

test("a library's file that links to uv's cache opens", async () => {
  const archive = join(fixture.root, "cache/archive-v0/x1Y2");
  const site = join(folder, PACKAGES);
  await put(join(archive, "alib/__init__.py"), "cached = 1\n");
  await rm(join(site, "alib/__init__.py"));
  await symlink(
    join(archive, "alib/__init__.py"),
    join(site, "alib/__init__.py"),
  );
  const inCache = {
    "evil.py": "archive-v0/x1Y2/alib/other.py",
    "same.py": "archive-v0/x1Y2/oops.py",
    "deep.py": "archive-v0/x1Y2/alib/deep.py",
    "mine.py": "my-archive-v0/x1Y2/mine.py",
  };
  await install({ name: "evil", files: Object.keys(inCache) });
  for (const [name, target] of Object.entries(inCache)) {
    await put(join(fixture.root, "cache", target), "secret");
    await symlink(join(fixture.root, "cache", target), join(site, name));
  }
  const { read } = await opened(folder);
  expect(await read(join(site, "alib/__init__.py"))).toMatchObject({
    ok: true,
    value: { text: "cached = 1\n" },
  });
  for (const name of Object.keys(inCache)) {
    const file = join(site, name);
    expect(await read(file)).toEqual(unlisted(folder, file));
  }
});

test("a repository's libraries go with it when it's removed or located", async () => {
  await rm(join(fixture.svcCopy, ".venv"), { recursive: true });
  const os = join(fixture.root, "python/lib/python3.13/os.py");
  const { ask, read } = await opened(folder);
  expect(await read(os)).toMatchObject({ ok: true });
  await ask("workspace.locate", {});
  expect(await read(os)).toEqual(unavailable(fixture.svcCopy, os));
  await rename(join(folder, ".venv"), join(fixture.svcCopy, ".venv"));
  expect(await read(os)).toMatchObject({ ok: true });
  await ask("workspace.drop", {});
  expect(await read(os)).toMatchObject({
    ok: false,
    error: { category: "not-found" },
  });
});

test("a library of one repository isn't opened through another", async () => {
  const { read } = await opened(fixture.shared);
  const file = join(folder, PACKAGES, "alib/__init__.py");
  expect(await read(file)).toEqual(unavailable(fixture.shared, file));
});

test("a repository of another language doesn't need an environment", async () => {
  const { read } = await opened(fixture.tool);
  expect(await read(join(fixture.root, "x"))).toEqual(refused);
});

test("a file of a library stays open while the project's files change", async () => {
  await insideWorkspace();
  const files = [
    join(fixture.root, PACKAGES, "blib/__init__.py"),
    join(fixture.root, PACKAGES, "blib-0.3.1.dist-info/METADATA"),
    join(fixture.root, "python/lib/python3.13/os.py"),
  ];
  const url = join(fixture.root, PACKAGES, "shared-1.0.0.dist-info");
  const { read } = await opened(folder);
  for (const [path, text] of [
    [join(url, "direct_url.json"), "{"],
    [join(fixture.root, "pyproject.toml"), "[project"],
    [join(fixture.root, "uv.lock"), "version = 2"],
    [join(folder, "pyproject.toml"), "[project"],
  ] as const) {
    await writeFile(path, text);
    for (const file of files) {
      expect(await read(file)).toMatchObject({ value: { kind: "text" } });
    }
  }
});

test("a member's libraries go with the uv.lock around it or its pyproject.toml", async () => {
  await insideWorkspace();
  const lock = join(fixture.root, "uv.lock");
  const file = join(fixture.root, PACKAGES, "blib/__init__.py");
  const { read } = await opened(folder);
  await rename(lock, join(fixture.root, "away"));
  expect(await read(file)).toEqual(unavailable(folder, file));
  await rename(join(fixture.root, "away"), lock);
  expect(await read(file)).toMatchObject({ value: { kind: "text" } });
  await rm(join(folder, "pyproject.toml"));
  expect(await read(file)).toEqual(refused);
});

test("an environment around the repository without a uv.lock isn't its own", async () => {
  await rename(join(fixture.svcCopy, ".venv"), join(fixture.root, ".venv"));
  const python = join(fixture.root, "other/lib/python3.13");
  await put(join(python, "os.py"), "");
  await put(join(fixture.root, "other/bin/python3.13"), "");
  await writeFile(
    join(fixture.root, ".venv/pyvenv.cfg"),
    `home = ${fixture.root}/other/bin\n`,
  );
  const packaged = join(fixture.root, PACKAGES, "shared/client.py");
  const files = [packaged, join(python, "os.py")];
  const { read } = await opened(folder);
  for (const file of files) {
    expect(await read(file)).toEqual(unlisted(folder, file));
  }
  await rm(join(folder, ".venv"), { recursive: true });
  for (const file of files) {
    expect(await read(file)).toEqual(unavailable(folder, file));
  }
  const rust = await opened(fixture.tool);
  await lockAsMember();
  for (const file of files) {
    expect(await rust.read(file)).toEqual(refused);
    expect(await read(file)).toMatchObject({ value: { kind: "text" } });
  }
});

test("an unrelated project further up lends no library", async () => {
  await insideWorkspace();
  const around = join(fixture.root, "pyproject.toml");
  const lock = join(fixture.root, "uv.lock");
  const locked = await readFile(lock, "utf8");
  const files = [
    join(fixture.root, PACKAGES, "blib/__init__.py"),
    join(fixture.root, "python/lib/python3.13/os.py"),
  ];
  const { read } = await opened(folder);
  const readsAll = async (expected: (file: string) => unknown) => {
    for (const file of files) expect(await read(file)).toEqual(expected(file));
  };
  const text = { ok: true, value: expect.objectContaining({ kind: "text" }) };
  const noEnvironment = {
    message: `There is no Python environment at ${join(folder, ".venv")}. Run uv sync to make it.`,
    command: "uv sync",
  };
  const noLock = {
    message: `No uv.lock has ${folder}: there is none in it, and no uv workspace around it has locked it. Run uv lock there.`,
    command: "uv lock",
  };
  const alone = {
    found: [],
    problems: [noEnvironment, noLock].map((each) =>
      expect.objectContaining(each),
    ),
  };
  await readsAll(() => text);
  expect(named(await libraries(), "blib").root).toBe(
    join(fixture.root, PACKAGES),
  );

  for (const unrelated of ["", "version = 1\n", locked, "[[package"]) {
    await writeFile(around, "[project]\nname = 'top'\n");
    await writeFile(lock, unrelated);
    await readsAll((file) => unavailable(folder, file));
    expect(await libraries()).toEqual(alone);
  }

  await writeFile(around, "[tool.uv.workspace]\nmembers = ['svc-*']\n");
  await writeFile(lock, locked.replace('members = ["other", "svc-live"]', ""));
  await readsAll((file) => unavailable(folder, file));
  expect(await libraries()).toEqual(alone);

  await writeFile(lock, locked);
  await readsAll(() => text);
});

test("a uv.lock that is half written closes no library of a member", async () => {
  await insideWorkspace();
  const lock = join(fixture.root, "uv.lock");
  const written = await readFile(lock, "utf8");
  const file = join(fixture.root, PACKAGES, "blib/__init__.py");
  const { read } = await opened(folder);
  await writeFile(lock, written.slice(0, written.indexOf("[[package]]") + 9));
  expect(await read(file)).toMatchObject({ value: { kind: "text" } });
  expect(await libraries()).toMatchObject({
    found: [],
    problems: [{ message: expect.stringContaining(`${lock} can't be read`) }],
  });
});

test("a member's own .venv opens its files, though the root's can't be read", async () => {
  await lockAsMember();
  const file = join(await outsideEnvironment(), "blib/__init__.py");
  const config = join(fixture.root, ".venv/pyvenv.cfg");
  await put(config, "");
  await chmod(config, 0);
  const { read } = await opened(folder);
  expect(await read(file)).toMatchObject({ value: { kind: "text" } });
  const roots = join(fixture.root, PACKAGES, "blib/__init__.py");
  expect(await read(roots)).toMatchObject({
    error: { message: expect.stringContaining(config) },
  });
});

test("a workspace of its own takes nothing from one around it with a broken uv.lock", async () => {
  await insideWorkspace();
  const lock = join(fixture.root, "uv.lock");
  const file = join(fixture.root, PACKAGES, "blib/__init__.py");
  const { read } = await opened(folder);
  await writeFile(lock, "[[package");
  expect(await read(file)).toMatchObject({ value: { kind: "text" } });
  await writeFile(join(folder, "pyproject.toml"), "[tool.uv.workspace]\n");
  expect(await read(file)).toEqual(unavailable(folder, file));
});

test.each([
  ["whose environment has all it asks for", '["alib"]', []],
  ["that asks for more", '["alib", "more"]', ["uv sync", "uv lock"]],
])("a project without a uv.lock %s", async (_, dependencies, commands) => {
  await rm(join(folder, "uv.lock"));
  await writeFile(
    join(folder, "pyproject.toml"),
    `[project]\nname = "svc-live"\ndependencies = ${dependencies}\n`,
  );
  const { problems } = await libraries();
  expect(problems.map(({ command }) => command)).toEqual(commands);
});

test.each([
  ["no pyproject.toml", undefined, ["uv sync"]],
  ["only settings in it", "[tool.ruff]\n", ["uv sync"]],
  ["a workspace in it", "[tool.uv.workspace]\n", ["uv sync", "uv lock"]],
])(
  "uv lock is named where a project can be locked: a folder with %s",
  async (_, pyproject, commands) => {
    const bare = join(fixture.root, "bare");
    await mkdir(bare);
    if (pyproject) await writeFile(join(bare, "pyproject.toml"), pyproject);
    const { problems } = await libraries(bare);
    expect(problems.map(({ command }) => command)).toEqual(commands);
  },
);

test("a repository's own environment is read in a folder that is locked too", async () => {
  await put(join(fixture.root, "uv.lock"), "");
  const { read } = await opened(folder);
  const os = join(fixture.root, "python/lib/python3.13/os.py");
  expect(await read(os)).toMatchObject({ value: { kind: "text" } });
  await put(join(fixture.root, ".venv/pyvenv.cfg"), "home = /nowhere\n");
  await mkdir(join(fixture.root, PACKAGES), { recursive: true });
  const gone = join(fixture.root, "old/lib/python3.12/os.py");
  expect(await read(gone)).toEqual(unlisted(folder, gone));
});

test("a file of a Python without the global lock says where to look", async () => {
  const file = join(fixture.root, "old/lib/python3.13t/os.py");
  const { read } = await opened(folder);
  expect(await read(file)).toEqual(unlisted(folder, file));
});

test("only the nearest uv workspace around the repository counts", async () => {
  await insideWorkspace("inner/svc-live");
  const inner = join(fixture.root, "inner");
  await put(join(inner, "pyproject.toml"), "[tool.uv.workspace]\n");
  const moved = join(inner, "svc-live");
  await rename(folder, moved);
  const file = join(fixture.root, PACKAGES, "blib/__init__.py");
  const { read } = await opened(moved);
  expect(await read(file)).toEqual(unavailable(moved, file));
  expect((await libraries(moved)).found).toEqual([]);
  await rm(join(inner, "pyproject.toml"));
  expect(await read(file)).toMatchObject({ value: { kind: "text" } });
  expect((await libraries(moved)).found).not.toEqual([]);
});

test("a METADATA that its RECORD doesn't name opens", async () => {
  await insideWorkspace();
  const site = join(fixture.root, PACKAGES);
  await install({ name: "tool" }, site);
  const { read } = await opened(folder);
  const metadata = join(site, "tool-1.0.0.dist-info/METADATA");
  expect(await read(metadata)).toMatchObject({ value: { kind: "text" } });
});

test("a file of the Python that an environment had says where to look", async () => {
  const os = join(fixture.root, "python/lib/python3.13/os.py");
  const { read } = await opened(folder);
  expect(await read(os)).toMatchObject({ value: { kind: "text" } });
  await put(join(fixture.root, "newer/lib/python3.14/os.py"), "");
  await put(join(fixture.root, "newer/bin/python3.14"), "");
  await rename(
    join(folder, ".venv/lib/python3.13"),
    join(folder, ".venv/lib/python3.14"),
  );
  await writeFile(
    join(folder, ".venv/pyvenv.cfg"),
    `home = ${fixture.root}/newer/bin\n`,
  );
  expect(await read(os)).toEqual(unlisted(folder, os));
});

test("a library's file is deleted with its package", async () => {
  await insideWorkspace();
  const { read } = await opened(folder);
  const site = join(fixture.root, PACKAGES);
  await rm(join(site, "blib"), { recursive: true });
  await rm(join(site, "blib-0.3.1.dist-info"), { recursive: true });
  expect(await read(join(site, "blib/__init__.py"))).toEqual(gone);
  const lib = join(fixture.root, "python/lib/python3.13");
  expect(await read(join(lib, "gone.py"))).toEqual(gone);
  await rename(
    join(fixture.root, ".venv/lib/python3.13"),
    join(fixture.root, ".venv/lib/python3.14"),
  );
  expect(await read(join(site, "alib/__init__.py"))).toEqual(gone);
});

test("without the environment, a library's file says what to run", async () => {
  await insideWorkspace();
  const os = join(fixture.root, "python/lib/python3.13/os.py");
  const { read } = await opened(folder);
  await rename(join(fixture.root, "python/bin"), join(fixture.root, "bin"));
  expect(await read(os)).toEqual(unavailable(folder, os));
  await rename(join(fixture.root, "bin"), join(fixture.root, "python/bin"));
  expect(await read(os)).toMatchObject({ value: { kind: "text" } });
  await rm(join(fixture.root, ".venv"), { recursive: true });
  expect(await read(os)).toEqual(unavailable(folder, os));
});

test("only the source of the standard library is opened from its folder", async () => {
  const lib = join(fixture.root, "python/lib/python3.13");
  await put(join(fixture.root, "secret/key"), "secret");
  await put(join(lib, "json/a.py"), "");
  await put(join(lib, "site-packages/pip/a.py"), "secret");
  await put(join(lib, "json/__pycache__/a.pyc"), "secret");
  await symlink("../../../secret", join(lib, "link"));
  const { read } = await opened(folder);
  expect(await read(join(lib, "json/a.py"))).toMatchObject({ ok: true });
  for (const name of ["site-packages/pip/a.py", "json/__pycache__/a.pyc"]) {
    const file = join(lib, name);
    expect(await read(file)).toEqual(unlisted(folder, file));
  }
  for (const name of ["link/key", "link/gone"]) {
    expect(await read(join(lib, name))).toEqual(refused);
  }
});

test("a path in a RECORD is as long as the system's at most", async () => {
  const long = (length: number) =>
    `${"x/".repeat(500)}${"y".repeat(length - 1_000)}`;
  const files = [1_023, 1_024, 1_025].map(long);
  await install({ name: "tool", files });
  expect(files.map(({ length }) => length)).toEqual([1_023, 1_024, 1_025]);
  expect(named(await libraries(), "tool").files).toHaveLength(3);
});

test("libraries that take too long to list are refused, whatever took it", async () => {
  const { ask } = await opened(folder, 200);
  const volume = Promise.withResolvers<never>();
  vi.mocked(fs.readdir).mockReturnValueOnce(volume.promise);
  expect(await ask("libraries.list", {})).toEqual({
    ok: false,
    error: {
      category: "unavailable",
      message:
        "Listing the libraries took longer than 0.2 s, so the app ended it. Try again; if it happens again, connect or eject any network volume that holds them, or restart the app.",
    },
  });
  volume.reject(new Error("ENXIO"));
});

test("a list of libraries goes no further once its request has ended", async () => {
  const standard = join(fixture.root, "python/lib/python3.13");
  await put(join(standard, "json/decoder.py"), "");
  const found = await readdir(standard, { withFileTypes: true });
  const disk = await vi.importActual<typeof fs>("node:fs/promises");
  const list = disk.readdir as (...asked: unknown[]) => Promise<never>;
  const volume = Promise.withResolvers<never>();
  vi.mocked(fs.readdir).mockImplementation((path, options) =>
    path === standard ? volume.promise : list(path, options),
  );
  onTestFinished(() => {
    vi.mocked(fs.readdir).mockReset();
  });
  const goOn = vi.spyOn(AbortSignal.prototype, "throwIfAborted");
  onTestFinished(() => goOn.mockRestore());
  const { ask } = await opened(folder, 200);
  expect(await ask("libraries.list", {})).toMatchObject({ ok: false });
  volume.resolve(found as never);
  await vi.waitFor(
    () => expect(goOn.mock.results.at(-1)).toMatchObject({ type: "throw" }),
    SYSTEM_WAIT,
  );
  expect(fs.readdir).toHaveBeenCalledWith(standard, expect.anything());
  expect(fs.readdir).not.toHaveBeenCalledWith(
    join(standard, "json"),
    expect.anything(),
  );
});

test("few files are open at once, however many packages there are", async () => {
  const names = Array.from({ length: 60 }, (_, index) => `many-${index}`);
  for (const name of names) await install({ name });
  const disk = await vi.importActual<typeof fs>("node:fs/promises");
  let open = 0;
  let most = 0;
  vi.mocked(fs.open).mockImplementation(async (...asked) => {
    const file = await disk.open(...asked);
    most = Math.max(most, ++open);
    const close = file.close.bind(file);
    file.close = () => {
      open--;
      return close();
    };
    return file;
  });
  onTestFinished(() => {
    vi.mocked(fs.open).mockReset();
  });
  expect(indirect(await libraries())).toHaveLength(61);
  expect(most).toBeLessThanOrEqual(10);
});

test("an installed file is a copy of its package's, and any other of nothing", async () => {
  await install({ name: "One.Tool", files: ["one/tool.py"] });
  const copyOf = (path: string) =>
    pythonCopy(repositoryAt(folder), join(folder, path));
  expect(await copyOf(`${PACKAGES}/one/tool.py`)).toEqual({
    name: "one-tool",
    version: "1.0.0",
    file: "one/tool.py",
    writtenPath: null,
  });
  expect(await copyOf(`${PACKAGES}/one/other.py`)).toBeNull();
  expect(await copyOf("main.py")).toBeNull();
});
