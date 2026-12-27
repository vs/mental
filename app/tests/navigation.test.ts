import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  appendFile,
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual, promisify } from "node:util";
import {
  assert,
  beforeAll,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { dispatch } from "../desktop/dispatch.ts";
import { follow } from "../desktop/files/follow.ts";
import { desktopHandlers } from "../desktop/handlers.ts";
import { Settings } from "../desktop/settings.ts";
import { WorkspaceStore } from "../desktop/workspaces.ts";
import type {
  Found,
  Params,
  Payload,
  Place,
  Reply,
  Result,
} from "../host/contract.ts";
import { tools } from "../scripts/tools.ts";
import { type Fixture, makeFixture } from "./support/fixture.ts";
import { heardNames, inShort } from "./support/heard-names.ts";
import { heardUsages, shortly } from "./support/heard-usages.ts";
import { REAL_SYSTEM_MS, SYSTEM_WAIT } from "./support/limits.ts";
import { standInServer } from "./support/servers.ts";
import {
  expectEnded,
  startedByAnother,
  waitWhile,
} from "./support/stand-in.ts";
import { standInWindows } from "./support/stand-in-windows.ts";
import { followNothing } from "./support/told-changes.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

vi.mock("../desktop/files/follow.ts", { spy: true });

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

beforeEach(() => {
  followNothing();
  return prepare();
});

/** Writes a file, with every folder on its way. */
async function write(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

/** Asks the desktop part, and gives the problem of the first server. */
function handlersOf(store: WorkspaceStore) {
  let servers: Payload<"servers.changed"> = [];
  const heard = heardUsages();
  const names = heardNames();
  const onClosed: (() => void)[] = [];
  const { handlers, stop } = desktopHandlers(
    store,
    standInWindows({
      onMainClosed: (listener) => onClosed.push(listener),
      send: (event, payload) => {
        if (event === "servers.changed") servers = payload as typeof servers;
        heard.hear(event, payload);
        names.hear(event, payload);
      },
    }),
  );
  onTestFinished(stop);
  return {
    ask: (name: string, params: object) => dispatch(handlers, name, params),
    problem: () => servers[0]?.problem,
    servers: () => servers,
    heard,
    names,
    stop,
    closeMain: () => {
      for (const tell of onClosed) tell();
    },
  };
}

/** Each usage in short, by repository, once every one asked has finished. */
async function usagesFrom(
  { ask, heard }: ReturnType<typeof handlersOf>,
  ids: ReadonlyMap<string, string>,
  place: Place,
) {
  const search = randomUUID();
  const reply = (await ask("usages.find", { search, place })) as Reply<
    Result<"usages.find">
  >;
  if (!reply.ok) return reply;
  const { searching, problems: skipped, omitsUses } = reply.value;
  await heard.ended(search, searching.length);
  const nameOf = (id: string) => {
    const [folder] = [...ids].find(([, each]) => each === id) as [
      string,
      string,
    ];
    return basename(folder);
  };
  return {
    ok: true as const,
    usages: heard.usagesOf(search).map((each) => shortly(each, nameOf)),
    searching: searching.map(nameOf).sort(),
    omitsUses,
    skipped: skipped.map(({ repository, ...why }) => ({
      ...why,
      name: nameOf(repository),
    })),
    problems: heard
      .finishedOf(search)
      .flatMap(({ repository, problem }) =>
        problem ? [{ ...problem, name: nameOf(repository) }] : [],
      ),
  };
}

/** Where a text first is in a file, which is a repository's or a library's. */
async function placeOf(
  repository: string,
  folder: string,
  path: string,
  text: string,
) {
  const file = isAbsolute(path) ? path : join(folder, path);
  const all = (await readFile(file, "utf8")).replace(/^\uFEFF/, "");
  const index = all.indexOf(text);
  expect(index, `${text} in ${path}`).toBeGreaterThanOrEqual(0);
  const lines = all.slice(0, index).split(/\r\n|\r|\n/);
  return {
    repository,
    path,
    line: lines.length - 1,
    column: lines.at(-1)?.length as number,
  };
}

/** Searches by name, with no file open. */
async function namedIn(
  { ask, names }: ReturnType<typeof handlersOf>,
  ids: Map<string, string>,
  asked: Omit<Params<"names.search">, "search">,
) {
  const search = randomUUID();
  const reply = await ask("names.search", { search, ...asked });
  expect(reply).toEqual({ ok: true, value: undefined });
  const { results, more, problems } = await names.ended(search);
  const nameOf = (id: string) =>
    basename([...ids].find(([, each]) => each === id)?.[0] as string);
  return {
    results: results.map((each) => inShort(each, nameOf)),
    more,
    problems: problems.map(({ repository, message }) => ({
      name: nameOf(repository),
      message,
    })),
  };
}

/** The app with these folders added to one workspace, and trusted. */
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
    const { id } = await store.add(workspace, folder);
    if (isTrusted) await store.trust(id, folder);
    ids.set(folder, id);
  }
  const app = handlersOf(store);
  const { ask } = app;

  const at = (folder: string, path: string, text: string) =>
    placeOf(ids.get(folder) as string, folder, path, text);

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
    ...app,
    at,
    named: (what: "files" | "symbols", query: string) =>
      namedIn(app, ids, { workspace, what, query }),
    usages: async (folder: string, path: string, text: string) =>
      usagesFrom(app, ids, await at(folder, path, text)),
    store,
    workspace,
    idOf: (folder: string) => ids.get(folder) as string,
    jumpFrom,
    jump: async (folder: string, path: string, text: string) =>
      jumpFrom(await at(folder, path, text)),
  };
}

const found = (...values: Found[]) => ({ ok: true, value: values });
const direct = (place: Place): Found => ({
  place,
  installedCopy: null,
  problem: null,
});
const throughCopy = (place: Place, installedCopy: Place): Found => ({
  place,
  installedCopy,
  problem: null,
});
const refused = (category: string, message: string) => ({
  ok: false,
  error: { category, message: expect.stringContaining(message) },
});

test("F5 jumps to declarations", async () => {
  const { shared, svcLive, svcCopy, svcIndex, base, tool } = fixture;
  await write(join(svcLive, "unknown.py"), "nowhere()\n");
  const app = await openApp([shared, svcLive, svcCopy, svcIndex, base, tool]);
  const client = await app.at(shared, "src/shared/client.py", "Client:");
  expect(await app.jump(svcLive, "main.py", "Client()")).toEqual(
    found(direct(client)),
  );
  const copy = join(svcCopy, PACKAGES, "shared/client.py");
  expect(await app.jump(svcCopy, "main.py", "Client()")).toEqual(
    found(throughCopy(client, await app.at(svcCopy, copy, "Client:"))),
  );
  const published = join(svcIndex, PACKAGES, "shared/client.py");
  expect(await app.jump(svcIndex, "main.py", "Client()")).toEqual(
    found(direct(await app.at(svcIndex, published, "Client:"))),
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

const usagesInShared = [
  "shared src/shared/client.py:7:24 def default_client() -> [Client]:",
  "shared src/shared/client.py:8:11 return [Client]()",
  "shared src/shared/report.py:0:26 …om shared.client import [Client]",
  "shared src/shared/report.py:2:9 client = [Client]()",
];
const usagesInLive = [
  "svc-live main.py:1:26 …om shared.client import [Client]",
  "svc-live main.py:3:9 client = [Client]()",
];
const usagesInCopy = [
  "svc-copy main.py:0:26 …om shared.client import [Client] (through an installed copy)",
  "svc-copy main.py:2:9 client = [Client]() (through an installed copy)",
];

/** Says that a repository uses only the name of a package in this folder. */
const notSearched = (name: string, needed: string, folder: string) => ({
  name,
  message: `${name} depends on a package named ${needed}, but not by a path to ${folder}, so its usages aren't searched. To include them, have it depend on that folder by path, then search again.`,
  command: null,
});

/** Says that a repository asks for this folder but has another installed. */
const outOfStep = (name: string, needed: string, folder: string) => ({
  name,
  message: `${name} asks for ${needed} from ${folder}, but its installed copy is from elsewhere, so its usages aren't searched. Run uv sync there, then search again.`,
  command: "uv sync",
});

/** Every repository is added, with no file open and no server running. */
async function openAll() {
  const { shared, svcLive, svcCopy, svcIndex, base, tool } = fixture;
  const app = await openApp([shared, svcLive, svcCopy, svcIndex, base, tool]);
  expect(app.servers()).toEqual([]);
  return app;
}

test("F6 finds usages", async () => {
  const { shared, svcLive, svcCopy, svcIndex, tool } = fixture;
  const app = await openAll();
  const all = [...usagesInShared, ...usagesInLive, ...usagesInCopy].sort();
  const declared = await app.usages(shared, "src/shared/client.py", "Client:");
  assert(declared.ok);
  expect(declared.usages.toSorted()).toEqual(all);
  expect(declared).toMatchObject({
    searching: ["shared", "svc-copy", "svc-live"],
    skipped: [notSearched("svc-index", "shared", shared)],
    problems: [],
  });
  // At a use of it, in any repository, it is declared in the same place.
  for (const folder of [svcLive, svcCopy]) {
    const used = await app.usages(folder, "main.py", "Client()");
    assert(used.ok);
    expect(used.usages.toSorted()).toEqual(all);
  }
  // The published package is a library, and nothing else here has it.
  expect(await app.usages(svcIndex, "main.py", "Client()")).toMatchObject({
    usages: [
      "svc-index main.py:0:26 …om shared.client import [Client]",
      "svc-index main.py:2:9 client = [Client]()",
    ],
    searching: ["svc-index"],
    skipped: [
      {
        name: "shared",
        message: expect.stringContaining("no Python environment"),
      },
    ],
    problems: [],
  });
  const greeted = await app.usages(tool, "src/main.rs", "greet;");
  assert(greeted.ok);
  expect(greeted.usages).toContain("tool src/main.rs:0:10 use base::[greet];");
  expect(greeted.searching).toEqual(["base", "tool"]);
});

const usages = async (app: App, folder: string, path: string, at: string) => {
  const { skipped, searching } = (await app.usages(folder, path, at)) as {
    skipped: object[];
    searching: string[];
  };
  return { skipped, searching };
};

/** What is searched for `Client` from its declaration in `shared`. */
const usersOfClient = (app: App) =>
  usages(app, fixture.shared, "src/shared/client.py", "Client:");

test("a repository with a package of the name but no path to it is named, whether it needs the package itself or through another", async () => {
  const { shared, svcIndex } = fixture;
  const lock = join(svcIndex, "uv.lock");
  const through = (await readFile(lock, "utf8")).replace(
    'virtual = "." }\ndependencies = [{ name = "shared" }]',
    'virtual = "." }\ndependencies = [{ name = "middle" }]',
  );
  expect(through).toContain("middle");
  const app = await openApp([shared, svcIndex]);
  const named = {
    searching: ["shared"],
    skipped: [notSearched("svc-index", "shared", shared)],
  };
  expect(await usersOfClient(app)).toEqual(named);
  await writeFile(
    lock,
    `${through}\n[[package]]\nname = "middle"\nversion = "1"\nsource = { registry = "https://pypi.org/simple" }\ndependencies = [{ name = "shared" }]\n`,
  );
  await writeFile(
    join(svcIndex, "pyproject.toml"),
    '[project]\nname = "svc-index"\nversion = "1"\ndependencies = ["middle"]\n',
  );
  await app.ask("links.list", { workspace: app.workspace });
  expect(await usersOfClient(app)).toEqual(named);
});

test("a repository with a package of the name but no path to it is named without a lock file, by what is installed", async () => {
  const { shared, svcIndex } = fixture;
  await rm(join(svcIndex, "uv.lock"));
  await writeFile(
    join(svcIndex, "pyproject.toml"),
    '[project]\nname = "svc-index"\nversion = "1"\n',
  );
  const app = await openApp([shared, svcIndex]);
  expect(await usersOfClient(app)).toEqual({
    searching: ["shared"],
    skipped: [notSearched("svc-index", "shared", shared)],
  });
});

test("a repository with a package of the name but no path to it is named in Rust, whether it needs the crate itself or through another", async () => {
  const { root, base, tool } = fixture;
  const registryCrate = await installBase();
  const app = await openApp([base, tool]);
  const named = {
    searching: ["base"],
    skipped: [notSearched("tool", "base", base)],
  };
  const ask = () => usages(app, base, "src/lib.rs", "greet(");
  expect(await ask()).toEqual(named);
  const middle = join(root, "crates/middle");
  await cp(registryCrate, middle, { recursive: true });
  await write(
    join(middle, "Cargo.toml"),
    '[package]\nname = "middle"\nversion = "0.1.0"\nedition = "2024"\n\n[dependencies]\nbase = "0.1.0"\n',
  );
  await write(join(middle, "src/lib.rs"), "pub use base::greet;\n");
  const manifest = join(tool, "Cargo.toml");
  const text = await readFile(manifest, "utf8");
  await writeFile(manifest, text.replace('base = "', 'middle = "'));
  const lock = join(tool, "Cargo.lock");
  const locked = (await readFile(lock, "utf8")).replace(
    'dependencies = [\n "base",',
    'dependencies = [\n "middle",',
  );
  await writeFile(
    lock,
    `${locked}\n[[package]]\nname = "middle"\nversion = "0.1.0"\nsource = "${REGISTRY}"\nchecksum = "${NO_SUM}"\ndependencies = [\n "base",\n]\n`,
  );
  expect(
    await app.ask("links.list", { workspace: app.workspace }),
  ).toMatchObject({ value: { found: [], problems: [] } });
  expect(await ask()).toEqual(named);
});

test("a repository with a package of the name but no path to it is named by what can't be read, if its dependencies can't", async () => {
  const { shared, svcIndex } = fixture;
  await writeFile(join(svcIndex, "pyproject.toml"), "[project\n");
  const app = await openApp([shared, svcIndex]);
  expect(await usersOfClient(app)).toEqual({
    searching: ["shared"],
    skipped: [
      {
        name: "svc-index",
        message: expect.stringContaining(
          "Some links of svc-index can be missing",
        ),
        command: null,
      },
    ],
  });
});

test("a repository with a package of the name but no path to it isn't named if the package is one of its own", async () => {
  const { shared, svcLive } = fixture;
  const manifest = join(svcLive, "pyproject.toml");
  const text = await readFile(manifest, "utf8");
  await cp(shared, join(svcLive, "own"), { recursive: true });
  await writeFile(manifest, text.replace("../shared", "own"));
  await rm(join(svcLive, "uv.lock"));
  await rm(join(svcLive, ".venv"), { recursive: true });
  const app = await openApp([shared, svcLive]);
  expect(await usersOfClient(app)).toEqual({
    searching: ["shared"],
    skipped: [],
  });
});

test("a repository with a package of the name but no path to it is named by pyproject.toml alone, however it writes the name", async () => {
  const { shared, svcIndex } = fixture;
  for (const file of ["pyproject.toml", "uv.lock"]) {
    const path = join(shared, file);
    const text = await readFile(path, "utf8");
    await writeFile(path, text.replace('"shared"', '"My.Shared"'));
  }
  await rm(join(svcIndex, "uv.lock"));
  await rm(join(svcIndex, ".venv"), { recursive: true });
  await writeFile(
    join(svcIndex, "pyproject.toml"),
    '[project]\nname = "svc-index"\nversion = "1"\ndependencies = ["my_shared"]\n',
  );
  const app = await openApp([shared, svcIndex]);
  expect(await usersOfClient(app)).toEqual({
    searching: ["shared"],
    skipped: [notSearched("svc-index", "my-shared", shared)],
  });
});

test("a repository with a package of the name but no path to it isn't named if only another member of its uv workspace needs it", async () => {
  const { root, shared } = fixture;
  const mono = join(root, "mono");
  const member = (name: string, needs: string) =>
    `[[package]]\nname = "${name}"\nversion = "1"\nsource = { editable = "${name}" }\ndependencies = [${needs}]\n`;
  await write(
    join(mono, "pyproject.toml"),
    '[tool.uv.workspace]\nmembers = ["api", "lib"]\n',
  );
  await write(
    join(mono, "uv.lock"),
    `version = 1\n[manifest]\nmembers = ["api", "lib"]\n${member("api", "")}${member("lib", '{ name = "shared" }')}[[package]]\nname = "shared"\nversion = "1"\nsource = { registry = "https://pypi.org/simple" }\n`,
  );
  for (const name of ["api", "lib"]) {
    await write(
      join(mono, name, "pyproject.toml"),
      `[project]\nname = "${name}"\nversion = "1"\n`,
    );
  }
  const app = await openApp([shared, join(mono, "api"), join(mono, "lib")]);
  expect(await usersOfClient(app)).toEqual({
    searching: ["shared"],
    skipped: [notSearched("lib", "shared", shared)],
  });
});

test("a repository with a package of the name but no path to it is named once if some of its links can be missing", async () => {
  const { shared, svcIndex } = fixture;
  await writeFile(
    join(svcIndex, PACKAGES, "shared-1.0.0.dist-info/direct_url.json"),
    "{",
  );
  const app = await openApp([shared, svcIndex]);
  expect(await usersOfClient(app)).toMatchObject({
    searching: ["shared"],
    skipped: [
      {
        message: expect.stringContaining(
          "Some links of svc-index can be missing",
        ),
      },
    ],
  });
});

test("a repository with a package of the name but no path to it can use a parameter, whose usages elsewhere aren't listed", async () => {
  const { shared, svcIndex } = fixture;
  const app = await openApp([shared, svcIndex]);
  expect(
    await app.usages(shared, "src/shared/client.py", "name:"),
  ).toMatchObject({ searching: ["shared"], omitsUses: true });
});

/** Gives a rust-analyzer that does something else in one repository. */
async function strangeIn(repository: string, instead: string): Promise<string> {
  const program = join(fixture.root, "strange");
  await write(
    program,
    `#!/bin/sh\n[ "$1" != --version ] && [ "$(pwd -P)" = '${await realpath(repository)}' ] && ${instead}\nexec '${RUST_ANALYZER}' "$@"\n`,
  );
  await chmod(program, 0o755);
  return program;
}

type App = Awaited<ReturnType<typeof openApp>>;

test.each<[string, (app: App) => unknown]>([
  [
    "a repository is removed",
    ({ ask, idOf }) =>
      ask("workspace.drop", { repository: idOf(fixture.base) }),
  ],
  [
    "another workspace is switched to",
    async ({ ask, store }) =>
      ask("workspace.switch", {
        workspace: (await store.create("Others")).id,
      }),
  ],
  [
    "another workspace is opened",
    async ({ ask, store }) =>
      ask("workspace.open", { workspace: (await store.create("Others")).id }),
  ],
  [
    "the workspace is removed",
    ({ ask, workspace }) => ask("workspace.remove", { workspace }),
  ],
  ["the main window closes", ({ closeMain }) => closeMain()],
  ["the app stops", ({ stop }) => stop()],
])("usages and names are searched no further once %s", async (_, change) => {
  const { base, tool } = fixture;
  const app = await openApp(
    [base, tool],
    true,
    await strangeIn(base, "exec sleep 600"),
  );
  const { heard, names } = app;
  const search = randomUUID();
  const named = { search, workspace: app.workspace, query: "greet" };
  await app.ask("names.search", { ...named, what: "symbols" });
  const byName = () => names.of(search).at(-1)?.waiting;
  await names.until(() => byName()?.length === 1);
  expect(byName()).toEqual([app.idOf(base)]);
  const place = await app.at(tool, "src/main.rs", "greet;");
  expect(await app.ask("usages.find", { search, place })).toMatchObject({
    ok: true,
  });
  const ofBase = () =>
    heard
      .finishedOf(search)
      .filter(({ repository }) => repository === app.idOf(base));
  expect(ofBase()).toEqual([]);
  expect(await change(app)).not.toMatchObject({ ok: false });
  await heard.until(() => ofBase().length > 0);
  expect(ofBase()).toEqual([
    expect.objectContaining({
      problem: {
        message: expect.stringContaining("The search was stopped"),
        command: null,
      },
    }),
  ]);
  const ended = await names.ended(search);
  expect(ended.problems).toEqual([
    {
      repository: app.idOf(base),
      message: expect.stringContaining("The search was stopped"),
      command: null,
      asksTrust: false,
    },
  ]);
});

test("usages of a repository whose server fails are missed, and it is named", async () => {
  const { base, tool } = fixture;
  const app = await openApp(
    [base, tool],
    true,
    await strangeIn(base, "exit 3"),
  );
  const from = await app.usages(tool, "src/main.rs", "greet;");
  assert(from.ok);
  expect(from.usages).toContain("tool src/main.rs:0:10 use base::[greet];");
  expect(from.problems).toEqual([expect.objectContaining({ name: "base" })]);
});

test("usages are found from a declaration whose own repository's server fails", async () => {
  const { base, tool } = fixture;
  const app = await openApp(
    [base, tool],
    true,
    await strangeIn(base, "exit 3"),
  );
  const from = await app.usages(base, "src/lib.rs", "greet(");
  assert(from.ok);
  expect(from.usages).toContain("tool src/main.rs:0:10 use base::[greet];");
  expect(from.problems).toEqual([expect.objectContaining({ name: "base" })]);
});

test("usages of a parameter are searched where it is declared and where the search began", async () => {
  const { shared, svcLive, svcCopy } = fixture;
  for (const folder of [svcLive, svcCopy]) {
    await write(
      join(folder, "named.py"),
      'from shared.client import Client\n\nClient().fetch(name="a")\n',
    );
  }
  const inShared = "shared src/shared/client.py:4:15 return [name]";
  const inLive = 'svc-live named.py:2:15 Client().fetch([name]="a")';
  const app = await openApp([shared, svcLive, svcCopy]);
  const whole = { ok: true, skipped: [], problems: [], omitsUses: true };
  expect(await app.usages(shared, "src/shared/client.py", "name:")).toEqual({
    ...whole,
    searching: ["shared"],
    usages: [inShared],
  });
  expect(app.servers()).toHaveLength(1);
  const used = await app.usages(svcLive, "named.py", "name=");
  expect(used).toEqual({
    ...whole,
    searching: ["shared", "svc-live"],
    usages: expect.arrayContaining([inShared, inLive]),
  });
  assert(used.ok);
  expect(used.usages).toHaveLength(2);
  expect(app.servers()).toHaveLength(2);
  // F12 stays in an installed copy, so what uses the original isn't listed.
  expect(await app.usages(svcCopy, "named.py", "name=")).toEqual({
    ...whole,
    searching: ["svc-copy"],
    usages: ['svc-copy named.py:2:15 Client().fetch([name]="a")'],
  });
});

test("usages of a parameter are all listed when nobody else can use it", async () => {
  const { shared, svcLive, base, tool } = fixture;
  await write(
    join(svcLive, "named.py"),
    'from shared.client import Client\n\nClient().fetch(name="a")\n',
  );
  const app = await openApp([shared, svcLive, base, tool]);
  expect(await app.usages(svcLive, "named.py", "name=")).toMatchObject({
    searching: ["shared", "svc-live"],
    omitsUses: false,
  });
  expect(await app.usages(base, "src/lib.rs", "name:")).toEqual({
    ok: true,
    searching: ["base"],
    omitsUses: false,
    skipped: [],
    problems: [],
    usages: ["base src/lib.rs:3:13 Greeting([name].to_owned())"],
  });
  expect(
    await app.usages(shared, "src/shared/client.py", "Client:"),
  ).toMatchObject({ omitsUses: false });
});

test("usages of an attribute that a method declares are in each repository", async () => {
  const { shared, svcLive } = fixture;
  await write(
    join(shared, "src/shared/sized.py"),
    "class Sized:\n    def __init__(self) -> None:\n        self.size = 1\n\n    def twice(self) -> int:\n        return self.size * 2\n",
  );
  await write(
    join(svcLive, "sized.py"),
    "from shared.sized import Sized\n\nSized().size\n",
  );
  const app = await openApp([shared, svcLive]);
  for (const [folder, path, text] of [
    [shared, "src/shared/sized.py", "size = 1"],
    [svcLive, "sized.py", "size\n"],
  ] as const) {
    const found = await app.usages(folder, path, text);
    assert(found.ok);
    expect(found.usages.toSorted()).toEqual([
      "shared src/shared/sized.py:5:20 return self.[size] * 2",
      "svc-live sized.py:2:8 Sized().[size]",
    ]);
  }
});

test("usages of the first name in a module are found by another name", async () => {
  const { shared, svcLive } = fixture;
  await write(join(shared, "src/shared/first.py"), "first = 1\n");
  await write(join(shared, "src/shared/second.py"), "\nfirst = 1\n");
  await write(
    join(svcLive, "first.py"),
    "from shared.first import first as other\n\nother\nimport shared.second\n",
  );
  const app = await openApp([shared, svcLive]);
  const found = await app.usages(svcLive, "first.py", "other\nimport");
  assert(found.ok);
  expect(found.usages.toSorted()).toEqual([
    "svc-live first.py:0:25 …rom shared.first import [first] as other",
  ]);
  expect(await app.usages(svcLive, "first.py", "second\n")).toEqual(
    refused("validation", "This is a module"),
  );
});

test("usages are searched beyond a repository that can't be asked", async () => {
  const { root, base, tool } = fixture;
  const top = join(root, "top");
  await cp(tool, top, { recursive: true });
  await write(join(tool, "src/lib.rs"), "pub use base::greet;\n");
  await write(
    join(top, "Cargo.toml"),
    '[package]\nname = "top"\nversion = "0.1.0"\nedition = "2024"\n\n[dependencies]\ntool = { path = "../tool" }\n',
  );
  await write(
    join(top, "Cargo.lock"),
    `${await readFile(join(tool, "Cargo.lock"), "utf8")}\n[[package]]\nname = "top"\nversion = "0.1.0"\ndependencies = [\n "tool",\n]\n`,
  );
  await write(
    join(top, "src/main.rs"),
    'use tool::greet;\n\nfn main() {\n    greet("top");\n}\n',
  );
  const app = await openApp([base, tool, top], false);
  for (const folder of [base, top]) {
    await app.store.trust(app.idOf(folder), folder);
  }
  const found = await app.usages(base, "src/lib.rs", "greet(");
  assert(found.ok);
  expect(found.searching).toEqual(["base", "top"]);
  expect(found.skipped).toEqual([expect.objectContaining({ name: "tool" })]);
  expect(found.usages).toEqual(
    expect.arrayContaining([
      "top src/main.rs:0:10 use tool::[greet];",
      'top src/main.rs:3:4 [greet]("top");',
    ]),
  );
});

test("usages in Rust are searched only where the repository is trusted", async () => {
  const { base, tool } = fixture;
  const app = await openApp([base, tool], false);
  await app.store.trust(app.idOf(base), base);
  const { ok, ...found } = await app.usages(base, "src/lib.rs", "greet(");
  expect(ok).toBe(true);
  expect(found).toMatchObject({
    searching: ["base"],
    skipped: [
      {
        name: "tool",
        message: expect.stringContaining("only once you trust it"),
      },
    ],
    problems: [],
  });
});

test("usages of one language are asked for of its server alone", async () => {
  const { tool } = fixture;
  const app = await openBothLanguages();
  const inPython = await app.usages(tool, "greet.py", "greet()\n");
  expect(inPython).toMatchObject({
    usages: ["tool greet.py:1:0 [greet]()"],
    searching: ["tool"],
    problems: [],
  });
  expect(app.servers().map(({ language }) => language)).toEqual(["python"]);
  const inRust = await app.usages(tool, "src/main.rs", "greet;");
  expect(inRust).toMatchObject({ searching: ["base", "tool"], problems: [] });
});

test.each<[string, string, (copy: string) => Promise<unknown>, string]>([
  ["the same version", "1.2.0", async () => {}, ""],
  [
    "an edited copy",
    "1.2.0",
    async (copy) =>
      writeFile(copy, `# Newer.\n${await readFile(copy, "utf8")}`),
    " (matched by name)",
  ],
  ["another version", "1.3.0", async () => {}, " (matched by name)"],
])(
  "usages of a library's name are in each repository that has %s",
  async (_, version, change, how) => {
    const { shared, svcLive, svcCopy } = fixture;
    await cp(join(svcLive, PACKAGES, "alib"), join(svcCopy, PACKAGES, "alib"), {
      recursive: true,
    });
    await cp(
      join(svcLive, PACKAGES, "alib-1.2.0.dist-info"),
      join(svcCopy, PACKAGES, `alib-${version}.dist-info`),
      { recursive: true },
    );
    await change(join(svcCopy, PACKAGES, "alib/__init__.py"));
    await write(join(svcCopy, "alpha.py"), "from alib import Alpha\nAlpha()\n");
    const app = await openApp([shared, svcLive, svcCopy]);
    const result = await app.usages(svcLive, "main.py", "Alpha()");
    assert(result.ok);
    expect(result.usages.toSorted()).toEqual([
      `svc-copy alpha.py:0:17 from alib import [Alpha]${how}`,
      `svc-copy alpha.py:1:0 [Alpha]()${how}`,
      expect.stringMatching(
        /^svc-live main\.py:\d+:\d+ from alib import \[Alpha\]/,
      ),
      expect.stringMatching(/^svc-live main\.py:\d+:\d+ .*\[Alpha\]\(\)/),
    ]);
  },
);

test("usages of what Cargo installs are in each repository that uses it", async () => {
  const { root, tool } = fixture;
  await installBase();
  await installStandardLibrary();
  await write(
    join(tool, "src/main.rs"),
    'fn main() { base::greet("a"); let _ = std::Vec; }\n',
  );
  const other = join(root, "other");
  await cp(tool, other, { recursive: true });
  const app = await openApp([tool, other]);
  for (const [name, line] of [
    ["greet", 'fn main() { base::[greet]("a"); let _ = std::Vec; }'],
    ["Vec", '…reet("a"); let _ = std::[Vec]; }'],
  ] as const) {
    const result = await app.usages(tool, "src/main.rs", name);
    assert(result.ok);
    expect(result.usages.toSorted()).toEqual([
      expect.stringMatching(/^other src\/main\.rs:0:\d+ /),
      expect.stringMatching(/^tool src\/main\.rs:0:\d+ /),
    ]);
    for (const usage of result.usages) expect(usage).toContain(line);
  }
});

test("usages of a library are searched in no repository whose file of the same path is another library's", async () => {
  const { root, svcIndex } = fixture;
  const other = join(root, "other");
  await cp(svcIndex, other, { recursive: true });
  const site = join(other, PACKAGES);
  await rename(
    join(site, "shared-1.0.0.dist-info"),
    join(site, "other-1.0.0.dist-info"),
  );
  const app = await openApp([svcIndex, other]);
  expect(await usages(app, svcIndex, "main.py", "Client()")).toEqual({
    searching: ["svc-index"],
    skipped: [],
  });
});

test("usages in Rust's library name a repository whose toolchain hasn't its sources", async () => {
  const { root, base, tool } = fixture;
  await installStandardLibrary();
  await write(join(tool, "src/main.rs"), "fn main() { let _ = std::Vec; }\n");
  const rustc = join(programs, "rustc");
  const [shebang, ...rest] = (await readFile(rustc, "utf8")).split("\n");
  const bare = `[ "$*" = "--print sysroot" ] && [ "$(pwd -P)" = '${await realpath(base)}' ] && echo '${root}' && exit`;
  await writeFile(rustc, [shebang, bare, ...rest].join("\n"));
  const app = await openApp([base, tool]);
  const result = await app.usages(tool, "src/main.rs", "Vec");
  expect(result).toMatchObject({
    ok: true,
    usages: [expect.stringMatching(/^tool src\/main\.rs:0:\d+ .*\[Vec\]/)],
    searching: ["tool"],
    skipped: [
      {
        name: "base",
        message: expect.stringContaining("no sources of the standard library"),
        command: "rustup component add rust-src",
      },
    ],
    problems: [],
  });
});

test("F8 searches by name", async () => {
  const app = await openAll();
  expect(await app.named("files", "client.py")).toEqual({
    results: ["shared src/shared/client.py"],
    more: 0,
    problems: [],
  });
  expect(app.servers()).toEqual([]);
  const { results, ...rest } = await app.named("symbols", "Client");
  expect(rest).toEqual({ more: 0, problems: [] });
  expect(results[0]).toBe("class Client shared src/shared/client.py:0:6");
  // Repositories with the same path are in the order of their made-up ids.
  expect(results.slice(1, 4).toSorted()).toEqual([
    "variable client svc-copy main.py:2:0",
    "variable client svc-index main.py:2:0",
    "variable client svc-live main.py:3:0",
  ]);
  expect(results.slice(4)).toEqual([
    "variable client shared src/shared/report.py:2:0",
    "function default_client shared src/shared/client.py:7:4",
  ]);
  expect(await app.named("symbols", "greet")).toEqual({
    results: [
      "function greet base src/lib.rs:2:7",
      "struct Greeting base src/lib.rs:0:11",
    ],
    more: 0,
    problems: [],
  });
});

test("symbols are found with what they are declared in", async () => {
  const { shared, base } = fixture;
  await write(
    join(shared, "src/shared/box.py"),
    "class Box:\n    def unpack(self): ...\n",
  );
  await write(
    join(base, "src/lib.rs"),
    "pub struct Case;\n\nimpl Case {\n    pub fn unpack(&self) {}\n}\n\npub const UNPACKED: u8 = 1;\n",
  );
  const app = await openApp([shared, base]);
  const { results } = await app.named("symbols", "unpack");
  expect(results).toEqual([
    "function Case.unpack base src/lib.rs:3:11",
    "method Box.unpack shared src/shared/box.py:1:8",
    "constant UNPACKED base src/lib.rs:6:10",
  ]);
});

test("a declaration leads to itself, an import elsewhere, and a name assigned again to each", async () => {
  const { shared, svcLive } = fixture;
  await write(
    join(svcLive, "own.py"),
    `from shared.client import Client

class Base:
    def send(self): ...

class Child(Base):
    def send(self): return 1

def make(size):
    return size

once = 1
again = 1
again = "2"
`,
  );
  const app = await openApp([shared, svcLive]);
  const leads = async (text: string, name: string) => {
    const { column, ...start } = await app.at(svcLive, "own.py", text);
    const from = { ...start, column: column + text.indexOf(name) };
    const reply = await app.jumpFrom(from);
    assert(reply.ok);
    return reply.value.map(({ place }) =>
      isDeepStrictEqual(place, from)
        ? "itself"
        : `${basename(place.path)}:${place.line + 1}`,
    );
  };
  expect({
    class: await leads("class Base", "Base"),
    method: await leads("def send(self): ...", "send"),
    overriding: await leads("def send(self): return", "send"),
    parameter: await leads("make(size", "size"),
    variable: await leads("once", "once"),
    first: await leads("again = 1", "again"),
    second: await leads('again = "2"', "again"),
    imported: await leads("import Client", "Client"),
  }).toEqual({
    class: ["itself"],
    method: ["itself"],
    overriding: ["itself"],
    parameter: ["itself"],
    variable: ["itself"],
    first: ["itself", "own.py:14"],
    second: ["own.py:13", "itself"],
    imported: ["client.py:1"],
  });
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

/** What the system tells of a folder that is followed, which can take it minutes. */
function reportChange(folder: string, path: string): void {
  const call = vi
    .mocked(follow)
    .mock.calls.findLast(([watched]) => watched === folder);
  call?.[1]([path]);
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
  await vi.waitFor(
    async () =>
      expect(await server.received()).toContainEqual(
        expect.objectContaining({
          method: "workspace/didChangeWatchedFiles",
          params: { changes: [{ uri: href, type: 2 }] },
        }),
      ),
    SYSTEM_WAIT,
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
    [
      "../shared/pyproject.toml",
      0,
      0,
      ["validation", "is outside the workspace's"],
    ],
    ["/etc/hosts", 0, 0, ["validation", "is outside the workspace's"]],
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
    `#!/bin/sh\nPATH="\${PATH#*:}"\nif [ "$(pwd -P)" = '${await realpath(folder)}' ]; then\n  echo run >> '${log}'\n  ${waitWhile(`-e '${hold}'`, root)}\nfi\nexec cargo "$@"\n`,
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

test("a Cargo that is held ends with what started it", async () => {
  const { runs, hang } = await watchCargo(fixture.tool);
  await hang();
  const cargo = join(programs, "cargo");
  const { starter, pid } = await startedByAnother(cargo, fixture.tool);
  await vi.waitFor(async () => expect(await runs()).toBe(1), SYSTEM_WAIT);
  starter.kill();
  await expectEnded(pid);
});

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

test("a registry's copy of an added crate opens itself", async () => {
  const { base, tool } = fixture;
  const lib = join(await installBase(), "src/lib.rs");
  const app = await openApp([base, tool]);
  expect(await app.jump(tool, "src/main.rs", "greet;")).toEqual(
    found(direct(await app.at(tool, lib, "greet("))),
  );
});

describe("in a repository with both languages", () => {
  test("the file says which one answers", async () => {
    const { base, tool } = fixture;
    const app = await openBothLanguages();
    expect(await app.jump(tool, "greet.py", "greet()\n")).toEqual(
      found(direct(await app.at(tool, "greet.py", "greet"))),
    );
    expect(await app.jump(tool, "src/main.rs", "greet;")).toEqual(
      found(direct(await app.at(base, "src/lib.rs", "greet("))),
    );
  });
});

/** Has `tool` hold Python beside its Rust, with a `greet` in each. */
async function openBothLanguages() {
  const { base, tool } = fixture;
  await write(
    join(tool, "pyproject.toml"),
    '[project]\nname = "tool"\nversion = "1"\n',
  );
  await write(join(tool, "greet.py"), "def greet(): ...\ngreet()\n");
  return openApp([base, tool]);
}

/** The module of the copy and of the added repository, and what uses it. */
async function copied(
  copy: string,
  added: string,
  use: string,
  module = "src/shared/client.py",
) {
  const { shared, svcCopy } = fixture;
  const inCopy = join(svcCopy, PACKAGES, "shared/client.py");
  await writeFile(inCopy, copy);
  await rm(join(shared, "src"), { recursive: true });
  await write(join(shared, module), added);
  await write(join(svcCopy, "use.py"), use);
  const app = await openApp([shared, svcCopy]);
  return {
    app,
    inCopy: (text: string) => app.at(svcCopy, inCopy, text),
    inAdded: (text: string) => app.at(shared, module, text),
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
    const { jump, inCopy, inAdded } = await copied(
      METHOD,
      `def fetch(): ...\n\n\n${METHOD}`,
      USES_METHOD,
      module,
    );
    const place = await inAdded("fetch(self)");
    expect(await jump("fetch()")).toEqual(
      found(throughCopy(place, await inCopy("fetch"))),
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
    "opens the copy without %s in the added repository",
    async (_, added, module) => {
      const { jump, inCopy } = await copied(METHOD, added, USES_METHOD, module);
      expect(await jump("fetch()")).toEqual(
        found(direct(await inCopy("fetch"))),
      );
    },
  );
});

describe("in an installed copy", () => {
  test("opens the module for a module", async () => {
    const { jump, inCopy, inAdded } = await copied(
      METHOD,
      `# Newer.\n${METHOD}`,
      "import shared.client\n",
    );
    expect(await jump("client")).toEqual(
      found(throughCopy(await inAdded("# Newer"), await inCopy("class"))),
    );
  });

  test("opens the declaration behind a name that `__init__.py` gives again", async () => {
    const { shared, svcCopy } = fixture;
    const { jump, inCopy, inAdded } = await copied(
      METHOD,
      `# Newer.\n${METHOD}`,
      "from shared import Client\n",
    );
    const again = "from .client import Client as Client\n";
    await write(join(svcCopy, PACKAGES, "shared/__init__.py"), again);
    await write(join(shared, "src/shared/__init__.py"), again);
    expect(await jump("Client")).toEqual(
      found(throughCopy(await inAdded("Client:"), await inCopy("Client:"))),
    );
  });

  test("is one place for overloads, and is found inside a function", async () => {
    const text =
      "from typing import overload\n@overload\ndef get(a: int) -> int: ...\n@overload\ndef get(a: str) -> str: ...\ndef get(a): return a\ndef outer():\n    def inner(): ...\n    inner()\n";
    const { app, jump, inCopy, inAdded } = await copied(
      text,
      `# Newer.\n${text}`,
      "from shared.client import get\nget\n",
    );
    const reply = await jump("get\n");
    expect(reply).toMatchObject({
      value: [{ place: await inAdded("get(a: int)") }],
    });
    const inner = await inCopy("inner()\n");
    expect(await app.jumpFrom(inner)).toEqual(
      found(throughCopy(await inAdded("inner():"), await inCopy("inner():"))),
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
        throughCopy(
          await app.at(shared, module, "Client:"),
          await app.at(svcCopy, copy, "Client:"),
        ),
      ),
    );
  });

  test("that isn't text in the added repository opens the copy and says so", async () => {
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

/** Has the installer say where `svc-copy` has `shared` from. */
const recorded = (record: object) =>
  writeFile(
    join(fixture.svcCopy, PACKAGES, "shared-1.0.0.dist-info/direct_url.json"),
    JSON.stringify(record),
  );

/** Has the installer say which folder it copied `shared` from. */
const installedFrom = (folder: string) =>
  recorded({ url: pathToFileURL(folder).href, dir_info: {} });

/** What a jump opens, and the copy that it came through. */
async function opened(app: App) {
  const reply = await app.jump(fixture.svcCopy, "main.py", "Client()");
  assert(reply.ok);
  expect(reply.value).toMatchObject([{ problem: null }]);
  return reply.value.map(({ place, installedCopy }) => [
    place.repository,
    place.path,
    installedCopy?.path,
  ]);
}
const copyIn = (folder: string) => join(folder, PACKAGES, "shared/client.py");

test("the repository of an installed copy is the closest one around the folder it was installed from", async () => {
  const { root, shared, svcCopy } = fixture;
  const outer = join(root, "outer");
  const inner = join(outer, "shared");
  await cp(shared, inner, { recursive: true });
  await installedFrom(inner);
  const app = await openApp([outer, inner, svcCopy]);
  expect(await opened(app)).toEqual([
    [app.idOf(inner), "src/shared/client.py", copyIn(svcCopy)],
  ]);
});

test("the repository of an installed copy is only the one that the installer names, and none of its name", async () => {
  const { root, shared, svcCopy } = fixture;
  const twin = join(root, "twin");
  await cp(shared, twin, { recursive: true });
  await installedFrom(twin);
  const app = await openApp([shared, twin, svcCopy]);
  // The lock file still has the path of `shared`.
  const links = () => app.ask("links.list", { workspace: app.workspace });
  const link = { from: app.idOf(svcCopy), to: app.idOf(twin) };
  expect(await links()).toMatchObject({ value: { found: [link] } });
  expect(await opened(app)).toEqual([
    [app.idOf(twin), "src/shared/client.py", copyIn(svcCopy)],
  ]);
  expect(await usersOfClient(app)).toMatchObject({
    skipped: [outOfStep("svc-copy", "shared", shared)],
  });
  await app.store.drop(app.idOf(twin));
  expect(await links()).toMatchObject({ value: { found: [] } });
  // Another workspace's repository isn't one to open from here.
  const { id: other } = await app.store.create("Other");
  await app.store.add(other, twin);
  expect(await opened(app)).toEqual([
    [app.idOf(svcCopy), copyIn(svcCopy), undefined],
  ]);
});

test("the repository of an installed copy is found through a symbolic link that the installer names", async () => {
  const { root, shared, svcCopy } = fixture;
  await symlink(shared, join(root, "linked"));
  await installedFrom(join(root, "linked"));
  const app = await openApp([shared, svcCopy]);
  expect(await opened(app)).toEqual([
    [app.idOf(shared), "src/shared/client.py", copyIn(svcCopy)],
  ]);
});

test("the repository of an installed copy is the one the lock file has by path if the installer names none", async () => {
  const { shared, svcCopy } = fixture;
  await rm(join(svcCopy, PACKAGES, "shared-1.0.0.dist-info/direct_url.json"));
  const app = await openApp([shared, svcCopy]);
  expect(await opened(app)).toEqual([
    [app.idOf(shared), "src/shared/client.py", copyIn(svcCopy)],
  ]);
});

test.each([
  [
    "a clone",
    {
      url: "https://example.com/shared",
      vcs_info: { vcs: "git", commit_id: "1" },
    },
  ],
  ["an archive", { url: "file:///shared.whl", archive_info: {} }],
])(
  "the repository of an installed copy is none if the installer names %s, whatever the lock file has",
  async (_, record) => {
    const { shared, svcCopy } = fixture;
    await recorded(record);
    const app = await openApp([shared, svcCopy]);
    expect(
      await app.ask("links.list", { workspace: app.workspace }),
    ).toMatchObject({ value: { found: [] } });
    expect(await opened(app)).toEqual([
      [app.idOf(svcCopy), copyIn(svcCopy), undefined],
    ]);
    expect(await usersOfClient(app)).toEqual({
      searching: ["shared"],
      skipped: [outOfStep("svc-copy", "shared", shared)],
    });
  },
);

/** Has the files of `svc-copy` ask for no package, with `shared` still installed. */
async function askForNothing() {
  const { svcCopy } = fixture;
  await writeFile(
    join(svcCopy, "pyproject.toml"),
    '[project]\nname = "svc-copy"\nversion = "1"\n',
  );
  await writeFile(
    join(svcCopy, "uv.lock"),
    'version = 1\n[[package]]\nname = "svc-copy"\nversion = "1"\nsource = { virtual = "." }\n',
  );
}

test("the repository of an installed copy is linked and searched though the project's files have no such package", async () => {
  const { root, shared, svcCopy } = fixture;
  await askForNothing();
  const app = await openApp([shared, svcCopy]);
  expect(await opened(app)).toEqual([
    [app.idOf(shared), "src/shared/client.py", copyIn(svcCopy)],
  ]);
  const link = { from: app.idOf(svcCopy), to: app.idOf(shared) };
  expect(
    await app.ask("links.list", { workspace: app.workspace }),
  ).toMatchObject({ value: { found: [link], problems: [] } });
  const declared = await app.usages(shared, "src/shared/client.py", "Client:");
  assert(declared.ok);
  expect(declared.usages.toSorted()).toEqual(
    [...usagesInShared, ...usagesInCopy].sort(),
  );
  expect(declared.skipped).toEqual([]);
  await installedFrom(join(root, "moved"));
  await app.ask("links.list", { workspace: app.workspace });
  expect(await usersOfClient(app)).toMatchObject({
    skipped: [notSearched("svc-copy", "shared", shared)],
  });
});

test.each([
  [
    "the lock file",
    (folder: string) =>
      writeFile(
        join(folder, "pyproject.toml"),
        '[project]\nname = "svc-copy"\nversion = "1"\ndependencies = ["shared"]\n',
      ),
  ],
  ["pyproject.toml", (folder: string) => rm(join(folder, "uv.lock"))],
])(
  "a repository that by %s has a package by path, but a copy from another folder installed, is named with what mends it",
  async (_, leave) => {
    const { root, shared, svcCopy } = fixture;
    await leave(svcCopy);
    await installedFrom(join(root, "moved"));
    const app = await openApp([shared, svcCopy]);
    expect(await usersOfClient(app)).toEqual({
      searching: ["shared"],
      skipped: [outOfStep("svc-copy", "shared", shared)],
    });
  },
);

test("a repository whose copy isn't from the folder that its files have is named though the package there isn't known", async () => {
  const { root, shared, svcCopy } = fixture;
  const mono = join(root, "mono");
  const inner = join(mono, "b");
  await cp(shared, inner, { recursive: true });
  await rm(join(svcCopy, "uv.lock"));
  const askFor = (...sources: [name: string, path: string][]) =>
    writeFile(
      join(svcCopy, "pyproject.toml"),
      `[project]\nname = "svc-copy"\nversion = "1"\ndependencies = ${JSON.stringify(sources.map(([name]) => name))}\n[tool.uv.sources]\n${sources.map(([name, path]) => `${name} = { path = "${path}" }\n`).join("")}`,
    );
  await askFor(["shared", "../mono/b"]);
  await installedFrom(join(root, "moved"));
  const app = await openApp([mono, svcCopy]);
  const users = async () => {
    await app.ask("links.list", { workspace: app.workspace });
    return usages(app, mono, "b/src/shared/client.py", "Client:");
  };
  const named = {
    searching: ["mono"],
    skipped: [outOfStep("svc-copy", "shared", inner)],
  };
  expect(await users()).toEqual(named);
  // The folder closest to the file decides, whatever is around it.
  await askFor(["outer", "../mono"], ["shared", "../mono/b"]);
  expect(await users()).toEqual(named);
  await installedFrom(inner);
  await write(
    join(svcCopy, PACKAGES, "outer-1.0.0.dist-info/direct_url.json"),
    JSON.stringify({ url: pathToFileURL(root).href, dir_info: {} }),
  );
  expect(await users()).toEqual({
    searching: ["mono", "svc-copy"],
    skipped: [],
  });
});

test("a repository whose path for a package of the name is another added repository isn't named", async () => {
  const { root, shared, svcCopy } = fixture;
  const twin = join(root, "twin");
  await cp(shared, twin, { recursive: true });
  await installedFrom(twin);
  for (const file of ["pyproject.toml", "uv.lock"]) {
    const path = join(svcCopy, file);
    const text = await readFile(path, "utf8");
    await writeFile(path, text.replace("../shared", "../twin"));
  }
  const app = await openApp([shared, twin, svcCopy]);
  expect(await usersOfClient(app)).toEqual({
    searching: ["shared"],
    skipped: [],
  });
  // It then depends on both, and its copy is still of the other.
  await rm(join(twin, "uv.lock"));
  await writeFile(
    join(twin, "pyproject.toml"),
    '[project]\nname = "shared"\nversion = "1"\ndependencies = ["first"]\n[tool.uv.sources]\nfirst = { path = "../shared" }\n',
  );
  await app.ask("links.list", { workspace: app.workspace });
  const linked = await app.usages(shared, "src/shared/client.py", "Client:");
  assert(linked.ok);
  // `twin` has no environment, so only what depends on it is searched.
  expect(linked.searching).toEqual(["shared", "svc-copy"]);
  expect(linked.usages.toSorted()).toEqual(usagesInShared.toSorted());
  // Once its folder isn't added, nothing here says which code that is.
  await app.store.drop(app.idOf(twin));
  expect(await usersOfClient(app)).toEqual({
    searching: ["shared"],
    skipped: [notSearched("svc-copy", "shared", shared)],
  });
});

/** Where a package is in a repository, and its module there and as installed. */
type Layout = [folder: string, module: string, installed: string];

test.each<[string, ...Layout]>([
  ["in a folder", "b", "src/shared/client.py", "shared/client.py"],
  ["of a module in no `src`", ".", "shared/client.py", "shared/client.py"],
  ["that is itself called `src`", ".", "src/client.py", "src/client.py"],
  ["of a module alone", "b", "src/client.py", "client.py"],
  [
    "whose module has become a package",
    ".",
    "src/shared/client/__init__.py",
    "shared/client.py",
  ],
])(
  "usages through a copy are found of a package %s",
  async (_, folder, module, installed) => {
    const { root, svcCopy } = fixture;
    const mono = join(root, "mono");
    const site = join(svcCopy, PACKAGES);
    const info = "shared-1.0.0.dist-info";
    const text = await readFile(copyIn(svcCopy), "utf8");
    await rm(join(site, "shared"), { recursive: true });
    await write(join(mono, folder, module), text);
    await write(join(site, installed), text);
    await writeFile(join(site, info, "RECORD"), `${installed},,\n`);
    await write(
      join(mono, folder, "pyproject.toml"),
      '[project]\nname = "shared"\nversion = "1"\n',
    );
    await installedFrom(join(mono, folder));
    const name = installed.slice(0, -".py".length).replaceAll("/", ".");
    await writeFile(
      join(svcCopy, "main.py"),
      `from ${name} import Client\nClient()\n`,
    );
    const app = await openApp([mono, svcCopy]);
    const file = join(folder, module);
    const reply = await app.jump(svcCopy, "main.py", "Client()");
    const at = await app.at(mono, file, "Client:");
    expect(reply).toMatchObject({ value: [{ place: at }] });
    const declared = await app.usages(mono, file, "Client:");
    expect(declared).toMatchObject({ skipped: [], problems: [] });
    assert(declared.ok);
    const through = / main\.py:(\S+) .*\(through an installed copy\)$/;
    expect(
      declared.usages.flatMap((each) => through.exec(each)?.[1] ?? []),
    ).toEqual([`0:${`from ${name} import `.length}`, "1:0"]);
    const fromUse = await app.usages(svcCopy, "main.py", "Client()");
    assert(fromUse.ok);
    expect(fromUse.usages.toSorted()).toEqual(declared.usages.toSorted());
  },
);

test("a repository with a clone installed that its files don't ask for isn't named", async () => {
  const { shared, svcCopy } = fixture;
  await askForNothing();
  await recorded({
    url: "https://example.com/shared",
    vcs_info: { vcs: "git", commit_id: "1" },
  });
  const app = await openApp([shared, svcCopy]);
  expect(await usersOfClient(app)).toEqual({
    searching: ["shared"],
    skipped: [],
  });
});

test("a repository with a broken record of a copy that its files don't ask for is named with what mends it", async () => {
  const { shared, svcCopy } = fixture;
  await askForNothing();
  const record = join(
    svcCopy,
    PACKAGES,
    "shared-1.0.0.dist-info/direct_url.json",
  );
  await writeFile(record, "{");
  const app = await openApp([shared, svcCopy]);
  expect(await usersOfClient(app)).toEqual({
    searching: ["shared"],
    skipped: [
      {
        name: "svc-copy",
        message: `Some links of svc-copy can be missing: ${record} is broken. Run uv sync --reinstall to write it again.`,
        command: "uv sync --reinstall",
      },
    ],
  });
});

test("the repository of an installed copy can hold a crate beside the package", async () => {
  const { shared, tool, svcCopy } = fixture;
  await cp(join(shared, "src/shared"), join(tool, "src/shared"), {
    recursive: true,
  });
  await cp(join(shared, "pyproject.toml"), join(tool, "pyproject.toml"));
  await installedFrom(tool);
  const app = await openApp([tool, svcCopy]);
  expect(await opened(app)).toEqual([
    [app.idOf(tool), "src/shared/client.py", copyIn(svcCopy)],
  ]);
  const declared = await app.usages(tool, "src/shared/client.py", "Client:");
  assert(declared.ok);
  expect(declared.usages).toEqual(expect.arrayContaining(usagesInCopy));
  expect(declared.skipped).toEqual([]);
});

test("the repository of an installed copy is found in the folder it was located in, before the links are", async () => {
  const { root, shared, svcCopy } = fixture;
  const located = join(root, "located");
  await installedFrom(located);
  const app = await openApp([shared, svcCopy]);
  await app.ask("links.list", { workspace: app.workspace });
  expect(await opened(app)).toEqual([
    [app.idOf(svcCopy), copyIn(svcCopy), undefined],
  ]);
  await cp(shared, located, { recursive: true });
  await app.store.locate(app.idOf(shared), located);
  expect(await opened(app)).toEqual([
    [app.idOf(shared), "src/shared/client.py", copyIn(svcCopy)],
  ]);
});

test("the repository of an installed copy opens though its own packages can't be read", async () => {
  const { shared, svcCopy } = fixture;
  await writeFile(join(shared, "pyproject.toml"), "[project\n");
  const app = await openApp([shared, svcCopy]);
  expect(await opened(app)).toEqual([
    [app.idOf(shared), "src/shared/client.py", copyIn(svcCopy)],
  ]);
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
    const lib = join(copy, "src/lib.rs");
    const declared = found(direct(await app.at(tool, lib, "greet(")));
    const jump = () => app.jump(tool, "src/main.rs", "greet;");
    await vi.waitFor(async () => expect(await jump()).toEqual(declared), {
      timeout: 30_000,
    });
    expect(await runs()).toBe(1);
    const letGo = await hang();
    const again = links();
    await vi.waitFor(async () => expect(await runs()).toBe(2), {
      timeout: 10_000,
    });
    expect(await jump()).toEqual(declared);
    expect(await runs()).toBe(2);
    await letGo();
    await again;
  });
});

describe("the added source of an installed copy", () => {
  test("is in `src` before a folder of the same name beside it", async () => {
    const { shared } = fixture;
    const beside = join(shared, "shared/client.py");
    const { jump, inCopy, inAdded } = await copied(METHOD, METHOD, USES_METHOD);
    await write(beside, METHOD);
    expect(await jump("fetch()")).toEqual(
      found(throughCopy(await inAdded("fetch"), await inCopy("fetch"))),
    );
  });
});

test("a declaration in a folder that isn't added says which to add", async () => {
  const { shared, svcLive } = fixture;
  const app = await openApp([svcLive]);
  expect(await app.jump(svcLive, "main.py", "Client()")).toEqual(
    refused(
      "validation",
      `${join(shared, "src/shared/client.py")} is outside the workspace's repositories and their libraries, so the app doesn't open it. Add the repository that holds it.`,
    ),
  );
});
