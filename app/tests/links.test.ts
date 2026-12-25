import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import {
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import * as fc from "fast-check";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  type Mock,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { dispatch } from "../desktop/dispatch.ts";
import { desktopHandlers } from "../desktop/handlers.ts";
import { Failure } from "../desktop/failure.ts";
import { awaitWatches, watchRepository } from "../desktop/files/watch.ts";
import {
  closestRepository,
  dependentsOf,
  findLinks,
  type RepositoryFacts,
} from "../desktop/links.ts";
import { linksOf, packagesOf } from "../desktop/repository-links.ts";
import { WorkspaceStore } from "../desktop/workspaces.ts";
import type { Link, Links, Repository } from "../host/contract.ts";
import { type Fixture, makeFixture } from "./support/fixture.ts";
import { REAL_SYSTEM_MS } from "./support/limits.ts";
import { standIn } from "./support/stand-in.ts";
import { standInWindows } from "./support/stand-in-windows.ts";
import { stayingLinked } from "./support/staying-linked.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

vi.mock("node:fs/promises", { spy: true });
vi.mock("../desktop/files/watch.ts", { spy: true });

type Watch = typeof watchRepository;

let fixture: Fixture;
/** The folders that the app follows now, and how each tells of its changes. */
const followed = new Map<string, Parameters<Watch>[1]>();

beforeEach(async () => {
  followed.clear();
  followWith(() => () => {});
  vi.mocked(awaitWatches).mockReturnValue();
  fixture = await makeFixture();
  vi.stubEnv("SHELL", "/usr/bin/false");
  vi.stubEnv("CARGO_HOME", join(fixture.root, "cargo-home"));
  vi.stubEnv("RUSTUP_AUTO_INSTALL", "0");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await fixture.remove();
});

function followWith(watch: Watch): void {
  vi.mocked(watchRepository).mockImplementation((folder, onChange, onEnd) => {
    const stop = watch(folder, onChange, (failure) => {
      followed.delete(folder);
      onEnd(failure);
    });
    followed.set(folder, onChange);
    return () => {
      followed.delete(folder);
      stop();
    };
  });
}

/** Watches folders for real, which blocks a test for as long as macOS is busy. */
async function followFolders(): Promise<void> {
  const real = await vi.importActual<{
    watchRepository: Watch;
    awaitWatches: typeof awaitWatches;
  }>("../desktop/files/watch.ts");
  followWith(real.watchRepository);
  vi.mocked(awaitWatches).mockImplementation(real.awaitWatches);
}

/** Tells the app of a change, for which macOS can take minutes. */
function tellChange(folder: string, path: string): void {
  const tell = followed.get(folder);
  if (!tell) throw new Error(`The app doesn't follow ${folder}.`);
  tell([path]);
}

function expectTold(send: Mock, repository: string, path: string): void {
  const change = { repository, paths: [path] };
  expect(send).toHaveBeenLastCalledWith("files.changed", change);
}

/** Links the folders into a workspace, and trusts those named. */
async function linked(folders: string[], trusted: string[] = []) {
  const store = new WorkspaceStore(join(fixture.root, "data"));
  const { id: workspace } = await store.create("Services");
  const named = new Map<string, string>();
  for (const folder of folders) {
    const { id } = await store.link(workspace, folder);
    named.set(folder, id);
    if (trusted.includes(folder)) await store.trust(id, folder);
  }
  const send = vi.fn();
  const { handlers, stop } = desktopHandlers(store, standInWindows({ send }));
  onTestFinished(stop);
  const idOf = (folder: string) => named.get(folder) as string;
  const nameOf = (id: string) =>
    [...named]
      .find(([, each]) => each === id)?.[0]
      .slice(fixture.root.length + 1);
  async function links(): Promise<Links> {
    const reply = await dispatch(handlers, "links.list", { workspace });
    if (!reply.ok) throw new Error(reply.error.message);
    return reply.value as Links;
  }
  return {
    ask: (name: string, params: object) => dispatch(handlers, name, params),
    idOf,
    links,
    send,
    workspace,
    found: async () =>
      (await links()).found
        .map(({ from, to, by }) => `${nameOf(from)} -> ${nameOf(to)} by ${by}`)
        .sort(),
    problems: async () =>
      (await links()).problems.map(({ repository, ...problem }) => ({
        repository: nameOf(repository),
        ...problem,
      })),
  };
}

async function put(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

const pyproject = (name: string, ...needs: string[]) =>
  `[project]\nname = "${name}"\nversion = "1.0.0"\ndependencies = ${JSON.stringify(needs)}\n`;

const lock = (
  ...packages: [name: string, source: string, needs?: string[]][]
) =>
  `version = 1\n${packages
    .map(
      ([name, source, needs = []]) =>
        `[[package]]\nname = "${name}"\nsource = { ${source} }\ndependencies = [${needs.map((need) => `{ name = "${need}" }`)}]\n`,
    )
    .join("")}`;

test("F3 derives links", async () => {
  await followFolders();
  const { shared, svcLive, svcCopy, base, tool } = fixture;
  const { ask, found, idOf, problems } = await linked(
    [shared, svcLive, svcCopy, base, tool],
    [base, tool],
  );
  expect(await problems()).toEqual([]);
  expect(await found()).toEqual([
    "svc-copy -> shared by name",
    "svc-live -> shared by path",
    "tool -> base by path",
  ]);
  await ask("workspace.unlink", { repository: idOf(shared) });
  expect(await found()).toEqual(["tool -> base by path"]);
});

test("links stay within one workspace, and one that is gone says so", async () => {
  const { shared, svcLive } = fixture;
  const { ask, found } = await linked([svcLive]);
  const other = (await ask("workspace.create", { name: "Other" })) as {
    value: { id: string };
  };
  const store = new WorkspaceStore(join(fixture.root, "data"));
  await store.link(other.value.id, shared);
  expect(await found()).toEqual([]);
  await ask("workspace.remove", { workspace: other.value.id });
  expect(await ask("links.list", { workspace: other.value.id })).toMatchObject({
    ok: false,
    error: { category: "not-found" },
  });
});

test("no Cargo runs in a repository that isn't trusted, and it has no links", async () => {
  const { base, tool, root } = fixture;
  const marker = join(root, "marker");
  const compiler = await standIn(
    join(root, "compiler"),
    `echo ran >> '${marker}'\nexec rustc "$@"`,
  );
  await put(
    join(tool, ".cargo/config.toml"),
    `[build]\nrustc = "${compiler}"\n`,
  );
  const { ask, found, idOf, problems } = await linked([base, tool]);
  expect(await found()).toEqual([]);
  expect(await problems()).toEqual([]);
  await expect(stat(marker)).rejects.toThrow("ENOENT");
  await ask("workspace.trust", { repository: idOf(tool), path: tool });
  expect(await found()).toEqual(["tool -> base by path"]);
  expect((await stat(marker)).size).toBeGreaterThan(0);
});

test("a repository that can't be read says why, and the others keep links", async () => {
  const { shared, svcLive, svcCopy, base, tool } = fixture;
  await writeFile(join(svcCopy, "pyproject.toml"), "[project");
  await rm(join(tool, "Cargo.lock"));
  const { found, problems } = await linked(
    [svcCopy, svcLive, shared, tool, base],
    [tool, base],
  );
  expect(await found()).toEqual(["svc-live -> shared by path"]);
  expect(await problems()).toEqual([
    {
      repository: "svc-copy",
      message: `Some links of svc-copy can be missing: ${svcCopy}/pyproject.toml can't be read: line 1 isn't valid TOML. Correct the file.`,
      command: null,
    },
    {
      repository: "tool",
      message: `Some links of tool can be missing: ${tool} has no Cargo.lock, which says the versions of its libraries. Run cargo generate-lockfile there.`,
      command: "cargo generate-lockfile",
    },
  ]);
});

test("a missing folder has no links, and links to it stay", async () => {
  const { shared, svcLive } = fixture;
  const { found, problems } = await linked([shared, svcLive]);
  await rm(shared, { recursive: true });
  expect(await found()).toEqual(["svc-live -> shared by path"]);
  await rm(svcLive, { recursive: true });
  expect(await found()).toEqual([]);
  expect(await problems()).toEqual([]);
});

test("a repository of both languages keeps the links of one if the other fails", async () => {
  const { shared, svcLive } = fixture;
  await writeFile(join(svcLive, "Cargo.toml"), "[package");
  const { found, problems } = await linked([shared, svcLive], [svcLive]);
  expect(await found()).toEqual(["svc-live -> shared by path"]);
  expect(await problems()).toMatchObject([
    { repository: "svc-live", command: "cargo tree --locked --offline" },
  ]);
});

const repositoryAt = (path: string, id = path): Repository => ({
  id,
  name: basename(path),
  path,
  languages: ["python"],
  state: "present",
  trusted: false,
});

test("a repository that is slow to read holds back no other's links", async () => {
  const { shared, svcLive, svcCopy } = fixture;
  const { open } = await vi.importActual<typeof fs>("node:fs/promises");
  const never = new Promise<never>(() => {});
  vi.mocked(fs.open).mockImplementation((path, ...rest) =>
    String(path).startsWith(svcCopy) ? never : open(path, ...rest),
  );
  onTestFinished(() => void vi.mocked(fs.open).mockReset());
  const repositories = [shared, svcLive, svcCopy].map((path) =>
    stayingLinked(repositoryAt(path)),
  );
  expect(await linksOf(repositories, 2_000)).toEqual({
    found: [{ from: svcLive, to: shared, by: "path" }],
    problems: [
      {
        repository: svcCopy,
        message:
          "Some links of svc-copy can be missing: reading its files took longer than 2 s. Connect a network volume or a disk that doesn't answer again, or eject it.",
        command: null,
      },
    ],
  });
});

/** Has the first read of a manifest wait, and then find this one. */
async function firstReads(manifest: string, text: string) {
  const old = join(fixture.root, "old.toml");
  await writeFile(old, text);
  const { open } = await vi.importActual<typeof fs>("node:fs/promises");
  const isRead = Promise.withResolvers<void>();
  let count = 0;
  vi.mocked(fs.open).mockImplementation(async (path, ...rest) => {
    if (path !== manifest) return open(path, ...rest);
    count += 1;
    if (count > 1) return open(path, ...rest);
    await isRead.promise;
    return open(old, ...rest);
  });
  onTestFinished(() => void vi.mocked(fs.open).mockReset());
  return { letGo: isRead.resolve, count: () => count };
}

describe("the packages of a repository", () => {
  test("are read once for the links and a jump at the same time", async () => {
    const { shared } = fixture;
    const manifest = join(shared, "pyproject.toml");
    const { letGo, count } = await firstReads(manifest, pyproject("shared"));
    const repository = stayingLinked(repositoryAt(shared));
    const links = linksOf([repository]);
    const packages = packagesOf(repository, "python");
    letGo();
    await links;
    expect((await packages).packages).toMatchObject([{ name: "shared" }]);
    expect(count()).toBe(1);
  });

  test("stay those of the newest read, though an older one ends later", async () => {
    const { shared } = fixture;
    await rm(join(shared, "uv.lock"));
    const manifest = join(shared, "pyproject.toml");
    const { letGo, count } = await firstReads(manifest, pyproject("old"));
    const repository = stayingLinked(repositoryAt(shared));
    const slow = linksOf([repository]);
    await vi.waitFor(() => expect(count()).toBe(1));
    await linksOf([repository]);
    letGo();
    await slow;
    const { packages } = await packagesOf(repository, "python");
    expect(packages).toMatchObject([{ name: "shared" }]);
  });
});

test("an installed folder counts without a lock file", async () => {
  const { svcLive, shared } = fixture;
  await rm(join(svcLive, "uv.lock"));
  await put(join(svcLive, "pyproject.toml"), pyproject("svc-live", "shared"));
  const { found } = await linked([shared, svcLive]);
  expect(await found()).toEqual(["svc-live -> shared by path"]);
});

async function expectLinkedByPath(folders: string[]) {
  const { found, problems } = await linked(folders);
  expect(await found()).toEqual(["svc-live -> shared by path"]);
  expect(await problems()).toEqual([]);
}

test("a lock file is enough without an environment", async () => {
  const { svcLive, shared } = fixture;
  await rm(join(svcLive, ".venv"), { recursive: true });
  await expectLinkedByPath([shared, svcLive]);
});

const sources = (...written: string[]) =>
  `[tool.uv.sources]\n${written.join("\n")}\n`;

test("a path in pyproject.toml links before anything is locked or installed", async () => {
  const { root, shared, svcLive, base, tool } = fixture;
  await rm(join(svcLive, "uv.lock"));
  await rm(join(svcLive, ".venv"), { recursive: true });
  const user = join(root, "user");
  await put(
    join(user, "pyproject.toml"),
    pyproject("user", "Other_Name", "marked", "elsewhere") +
      sources(
        'Other-Name = { path = "../base/python" }',
        "marked = [",
        '  { path = "../tool", marker = "sys_platform == \'darwin\'" },',
        '  { index = "pypi", marker = "sys_platform != \'darwin\'" },',
        "]",
        'elsewhere = { git = "https://example.com/elsewhere" }',
        'unasked = { path = "../shared" }',
      ),
  );
  const { found, problems } = await linked([shared, svcLive, base, tool, user]);
  expect(await found()).toEqual([
    "svc-live -> shared by path",
    "user -> base by path",
    "user -> tool by path",
  ]);
  expect(await problems()).toEqual([]);
});

test("a lock file wins over the paths in pyproject.toml", async () => {
  const { root, shared } = fixture;
  const user = join(root, "user");
  await put(
    join(user, "pyproject.toml"),
    pyproject("user", "shared") + sources('shared = { path = "../shared" }'),
  );
  const registry = 'registry = "https://pypi.org/simple"';
  await put(
    join(user, "uv.lock"),
    lock(["shared", registry], ["user", 'virtual = "."', ["shared"]]),
  );
  const { found } = await linked([shared, user]);
  expect(await found()).toEqual(["user -> shared by name"]);
});

test("a changed pyproject.toml is told of, and its links are then other ones", async () => {
  const { root, shared } = fixture;
  const user = join(root, "user");
  const file = join(user, "pyproject.toml");
  await put(file, pyproject("user"));
  const { ask, found, idOf, send } = await linked([shared, user]);
  expect(await found()).toEqual([]);
  const repository = idOf(user);
  await ask("files.list", { repository });
  await put(file, pyproject("user", "shared"));
  tellChange(user, "pyproject.toml");
  expectTold(send, repository, "pyproject.toml");
  expect(await found()).toEqual(["user -> shared by name"]);
});

test("a problem that is solved in a repository never opened is told of", async () => {
  const { base, tool } = fixture;
  const file = join(tool, "Cargo.lock");
  const locked = await readFile(file);
  await rm(file);
  const { found, idOf, problems, send } = await linked([base, tool], [tool]);
  expect(await problems()).toMatchObject([
    { repository: "tool", command: "cargo generate-lockfile" },
  ]);
  await writeFile(file, locked);
  tellChange(tool, "Cargo.lock");
  expectTold(send, idOf(tool), "Cargo.lock");
  expect(await problems()).toEqual([]);
  expect(await found()).toEqual(["tool -> base by path"]);
});

test("a package renamed in a repository never opened is told of", async () => {
  const { shared, svcCopy } = fixture;
  await rm(join(shared, "uv.lock"));
  const { found, idOf, send } = await linked([shared, svcCopy]);
  expect(await found()).toEqual(["svc-copy -> shared by name"]);
  await put(join(shared, "pyproject.toml"), pyproject("renamed"));
  tellChange(shared, "pyproject.toml");
  expectTold(send, idOf(shared), "pyproject.toml");
  expect(await found()).toEqual([]);
});

test("only repositories opened are followed once another workspace is shown", async () => {
  const { base, shared, svcCopy } = fixture;
  const { ask, idOf, links, send, workspace } = await linked([shared, svcCopy]);
  await links();
  await ask("files.list", { repository: idOf(shared) });
  const { value: other } = (await ask("workspace.create", {
    name: "Other",
  })) as { value: { id: string } };
  const beside = await new WorkspaceStore(join(fixture.root, "data")).link(
    other.id,
    base,
  );
  await ask("links.list", { workspace: other.id });
  expect([...followed.keys()].sort()).toEqual([base, shared]);
  tellChange(shared, "new.py");
  expectTold(send, idOf(shared), "new.py");
  tellChange(base, "new.py");
  expectTold(send, beside.id, "new.py");

  await ask("links.list", { workspace });
  tellChange(svcCopy, "new.py");
  expectTold(send, idOf(svcCopy), "new.py");
});

test("a repository that can't be followed says so, and its links show", async () => {
  const { shared, svcLive } = fixture;
  const { found, problems } = await linked([svcLive, shared]);
  vi.mocked(watchRepository).mockImplementationOnce(() => {
    const message = "No more watches.";
    throw new Failure({ category: "unavailable", message });
  });
  expect(await problems()).toMatchObject([
    {
      message: expect.stringMatching(
        /^Some links of (shared|svc-live) can be out of date: .*No more watches\./,
      ),
      command: null,
    },
  ]);
  expect(await found()).toEqual(["svc-live -> shared by path"]);
});

/** Lets every watch end right after it started, as the page then asks again. */
async function endingWatches() {
  const { shared, svcLive } = fixture;
  const app = await linked([svcLive, shared]);
  const reason = new Failure({ category: "unavailable", message: "No more." });
  vi.mocked(watchRepository).mockClear();
  vi.mocked(watchRepository).mockImplementation((_path, _changed, onEnd) => {
    setImmediate(() => onEnd(reason));
    return () => {};
  });
  const searches: Promise<unknown>[] = [];
  app.send.mockImplementation((event) => {
    if (event === "files.changed") searches.push(app.links());
  });
  return {
    ...app,
    searches,
    outOfDate: [svcLive, shared].map((folder) => ({
      repository: folder.slice(fixture.root.length + 1),
      message: expect.stringContaining("can be out of date: No more."),
      command: null,
    })),
  };
}

test("a repository whose watch ends isn't watched again by a search for links", async () => {
  const { links, problems, searches, outOfDate } = await endingWatches();
  await links();
  await expect.poll(() => searches.length).toBe(2);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(watchRepository).toHaveBeenCalledTimes(2);
  expect(searches).toHaveLength(2);
  await Promise.all(searches);
  expect(await problems()).toEqual(outOfDate);
});

test("a repository whose watch ended is watched again once the user acts", async () => {
  const { shared } = fixture;
  const { ask, idOf, links, problems, searches, outOfDate, workspace } =
    await endingWatches();
  await links();
  await expect.poll(() => searches.length).toBe(2);
  await Promise.all(searches);
  vi.mocked(watchRepository).mockReturnValue(() => {});

  await ask("files.list", { repository: idOf(shared) });
  expect(await problems()).toEqual(
    outOfDate.filter(({ repository }) => repository !== "shared"),
  );

  const { value: other } = (await ask("workspace.create", {
    name: "Other",
  })) as { value: { id: string } };
  await ask("links.list", { workspace: other.id });
  await ask("links.list", { workspace });
  expect(await problems()).toEqual([]);
});

test("a search for links waits once for the watches it starts, and a second starts none", async () => {
  const { shared, svcLive } = fixture;
  const { links } = await linked([svcLive, shared]);
  vi.mocked(watchRepository).mockClear();
  vi.mocked(awaitWatches).mockClear();
  await links();
  expect(watchRepository).toHaveBeenCalledTimes(2);
  expect(awaitWatches).toHaveBeenCalledOnce();
  expect(awaitWatches).toHaveBeenCalledAfter(vi.mocked(watchRepository));
  await links();
  expect(watchRepository).toHaveBeenCalledTimes(2);
});

test.each([
  { reader: fs.open, name: "links.list", of: "workspace" },
  { reader: fs.readdir, name: "files.list", of: "repository" },
] as const)(
  "watches are waited for before $name reads a file",
  async ({ reader, name, of }) => {
    const { shared } = fixture;
    const { ask, idOf, workspace } = await linked([shared]);
    const read = vi.mocked(reader as (path: string) => unknown).mockClear();
    const waited = vi.mocked(awaitWatches).mockClear();
    const ids = { workspace, repository: idOf(shared) };
    expect(await ask(name, { [of]: ids[of] })).toMatchObject({ ok: true });
    const first = read.mock.calls.findIndex(([path]) =>
      path.startsWith(shared),
    );
    expect(waited).toHaveBeenCalledOnce();
    expect(waited.mock.invocationCallOrder[0]).toBeLessThan(
      Number(read.mock.invocationCallOrder[first]),
    );
  },
);

test("a repository never opened that is moved away tells only of a change", async () => {
  await followFolders();
  const { shared, svcLive } = fixture;
  const { idOf, links, send } = await linked([svcLive, shared]);
  await links();
  const repository = idOf(shared);
  tellChange(shared, "new.py");
  expectTold(send, repository, "new.py");
  send.mockClear();
  await rename(shared, `${shared}-moved`);
  await vi.waitFor(
    () =>
      expect(send).toHaveBeenCalledWith("files.changed", {
        repository,
        paths: [""],
      }),
    { timeout: 10_000 },
  );
  await links();
  await rename(`${shared}-moved`, shared);
  await links();
  tellChange(shared, "back.py");
  expectTold(send, repository, "back.py");
  expect(send.mock.calls.map(([event]) => event)).not.toContain(
    "files.unwatched",
  );
});

const SHARED_INFO =
  ".venv/lib/python3.13/site-packages/shared-1.0.0.dist-info/direct_url.json";

test("a broken or unreadable record of an installed folder is a problem", async () => {
  const { svcLive, shared } = fixture;
  await rm(join(svcLive, "uv.lock"));
  await put(join(svcLive, "pyproject.toml"), pyproject("svc-live", "shared"));
  const record = join(svcLive, SHARED_INFO);
  await writeFile(record, "{");
  const { found, problems } = await linked([shared, svcLive]);
  expect(await found()).toEqual(["svc-live -> shared by name"]);
  expect(await problems()).toEqual([
    {
      repository: "svc-live",
      message: `Some links of svc-live can be missing: ${record} is broken. Run uv sync --reinstall to write it again.`,
      command: "uv sync --reinstall",
    },
  ]);
  await rm(record);
  await mkdir(record);
  expect(await found()).toEqual(["svc-live -> shared by name"]);
  expect(await problems()).toEqual([
    {
      repository: "svc-live",
      message: `Some links of svc-live can be missing: ${record} isn't a file. Put a file in its place, or remove it.`,
      command: null,
    },
  ]);
});

test("a broken record of a package nobody asks for is no problem", async () => {
  const { svcLive, shared } = fixture;
  const info = ".venv/lib/python3.13/site-packages/unasked-1.0.0.dist-info";
  await put(join(svcLive, info, "direct_url.json"), "{");
  await expectLinkedByPath([shared, svcLive]);
});

test("Python names are compared as PyPI does", async () => {
  const { root } = fixture;
  await put(join(root, "one/pyproject.toml"), pyproject("Shared.Lib__x"));
  await put(join(root, "two/pyproject.toml"), pyproject("two", "shared_LIB-X"));
  const { found } = await linked([join(root, "one"), join(root, "two")]);
  expect(await found()).toEqual(["two -> one by name"]);
});

test("each member of a uv workspace is the repository's own", async () => {
  const { root } = fixture;
  const mono = join(root, "mono");
  await put(
    join(mono, "pyproject.toml"),
    '[tool.uv.workspace]\nmembers = ["packages/*"]\n',
  );
  for (const name of ["api", "lib"]) {
    await put(join(mono, "packages", name, "pyproject.toml"), pyproject(name));
  }
  await put(
    join(mono, "uv.lock"),
    lock(
      ["api", 'editable = "packages/api"', ["lib", "out", "shared"]],
      ["lib", 'editable = "packages/lib"'],
      ["out", 'editable = "../out"', ["user"]],
      ["shared", 'registry = "https://pypi.org/simple"'],
      ["user", 'registry = "https://pypi.org/simple"'],
    ),
  );
  await put(join(root, "out/pyproject.toml"), pyproject("out"));
  await put(join(root, "user/pyproject.toml"), pyproject("user", "lib"));
  const all = ["mono", "out", "user", "shared"].map((name) => join(root, name));
  const { found } = await linked(all);
  expect(await found()).toEqual([
    "mono -> out by path",
    "mono -> shared by name",
    "user -> mono by name",
  ]);
  const { found: withLib } = await linked([join(mono, "packages/lib"), mono]);
  expect(await withLib()).toEqual(["mono -> mono/packages/lib by path"]);
});

const crate = (name: string, rest = "") =>
  `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2024"\n${rest}`;

test("each member of a Cargo workspace is the repository's own", async () => {
  const { base, root } = fixture;
  const mono = join(root, "crates");
  await put(
    join(mono, "Cargo.toml"),
    '[workspace]\nmembers = ["one", "two"]\nresolver = "3"\n',
  );
  await put(join(mono, "one/Cargo.toml"), crate("one"));
  await put(join(mono, "one/src/lib.rs"), "");
  await put(
    join(mono, "two/Cargo.toml"),
    crate(
      "two",
      `[dependencies]\none = { path = "../one" }\n[dev-dependencies]\nrenamed = { path = "../../base", package = "base" }\n`,
    ),
  );
  await put(join(mono, "two/src/lib.rs"), "");
  execFileSync("cargo", ["generate-lockfile", "--offline"], {
    cwd: mono,
    env: { ...process.env, RUSTUP_AUTO_INSTALL: "0" },
    stdio: "ignore",
    timeout: 30_000,
  });
  const { found, problems } = await linked([mono, base], [mono]);
  expect(await problems()).toEqual([]);
  expect(await found()).toEqual(["crates -> base by path"]);
});

test("symbolic links and .. lead to the linked folder", async () => {
  const { root, shared, svcCopy } = fixture;
  await symlink(shared, join(root, "alias"));
  await put(
    join(svcCopy, "uv.lock"),
    lock(
      ["shared", 'directory = "../svc-live/../alias"'],
      ["svc-copy", 'virtual = "."', ["shared"]],
    ),
  );
  const { found } = await linked([shared, svcCopy]);
  expect(await found()).toEqual(["svc-copy -> shared by path"]);
});

type Language = "python" | "rust";

const own = (
  path: string,
  name: string | null,
  needs: { name: string; path: string | null }[] = [],
  language: Language = "python",
) => ({ language, name, path, needs });

const facts = (
  path: string,
  ...packages: RepositoryFacts["packages"]
): RepositoryFacts => ({ repository: repositoryAt(path), packages });

const byPath = (path: string) => ({ name: "any", path });
const byName = (name: string) => ({ name, path: null });

test("a path links to the closest repository that holds it", () => {
  const user = facts(
    "/a/user",
    own("/a/user", "user", [byPath("/a/lib/in/x")]),
  );
  expect(findLinks([user, facts("/a/lib"), facts("/a/lib/in")])).toEqual([
    { from: "/a/user", to: "/a/lib/in", by: "path" },
  ]);
  expect(findLinks([user, facts("/a/lib/i")])).toEqual([]);
});

test("a path wins over a name, for a dependency and between repositories", () => {
  const both = { name: "lib", path: "/a/lib" };
  const named = facts("/a/named", own("/a/named", "lib"));
  const lib = facts("/a/lib", own("/a/lib", "lib"), own("/a/lib/b", "more"));
  const one = facts("/a/one", own("/a/one", "one", [both]));
  const two = facts(
    "/a/two",
    own("/a/two", "two", [byName("more"), both, byName("more")]),
  );
  expect(findLinks([named, lib, one])).toEqual([
    { from: "/a/one", to: "/a/lib", by: "path" },
  ]);
  expect(findLinks([lib, two])).toEqual([
    { from: "/a/two", to: "/a/lib", by: "path" },
  ]);
});

test("a path that is in no linked repository leaves the name", () => {
  expect(
    findLinks([
      facts("/a/one", own("/a/one", "one", [{ name: "lib", path: "/b/lib" }])),
      facts("/a/lib", own("/a/lib", "lib")),
    ]),
  ).toEqual([{ from: "/a/one", to: "/a/lib", by: "name" }]);
});

test("a name links to each repository that has it, in the same language", () => {
  const user = facts("/user", own("/user", "user", [byName("lib")]));
  const python = facts("/python", own("/python", "lib"));
  const rust = facts("/rust", own("/rust", "lib", [], "rust"));
  const fork = facts("/fork", own("/fork", "lib"));
  const unnamed = facts("/unnamed", own("/unnamed", null));
  expect(findLinks([user, python, rust, unnamed])).toEqual([
    { from: "/user", to: "/python", by: "name" },
  ]);
  expect(findLinks([user, python, fork])).toEqual([
    { from: "/user", to: "/fork", by: "name" },
    { from: "/user", to: "/python", by: "name" },
  ]);
});

test("a repository never links to itself, or past itself to a copy", () => {
  const packages = (folder: string) => [
    own(folder, "app", [byName("lib"), byPath(`${folder}/lib`)]),
    own(`${folder}/lib`, "lib", [byName("app")]),
  ];
  expect(
    findLinks([facts("/a", ...packages("/a")), facts("/b", ...packages("/b"))]),
  ).toEqual([]);
});

test("a package of a repository inside another is the inner one's alone", () => {
  const inner = own("/a/in", "in", [byName("lib")]);
  expect(
    findLinks([
      facts("/a", own("/a", "a"), inner),
      facts("/a/in", inner),
      facts("/lib", own("/lib", "lib"), own("/elsewhere", "a", [byName("in")])),
    ]),
  ).toEqual([{ from: "/a/in", to: "/lib", by: "name" }]);
});

const link = (from: string, to: string): Link => ({ from, to, by: "path" });

test("dependents are given once, nearest first, also in a cycle", () => {
  const links = [
    link("far", "near-b"),
    link("near-b", "lib"),
    link("near-a", "lib"),
    link("near-b", "near-a"),
    link("lib", "far"),
    link("lib", "apart"),
  ];
  expect(dependentsOf(links, "lib")).toEqual(["near-a", "near-b", "far"]);
  expect(dependentsOf(links, "nothing")).toEqual([]);
});

test("the closest repository is the innermost folder around a path", () => {
  const [lib, library, inner] = ["/a/lib", "/a/library", "/a/lib/in"].map(
    (path) => repositoryAt(path),
  ) as [Repository, Repository, Repository];
  const all = [inner, library, lib];
  expect(closestRepository("/a/library/x.py", all)).toBe(library);
  expect(closestRepository("/a/lib", all)).toBe(lib);
  expect(closestRepository("/a/lib/inner.py", all)).toBe(lib);
  expect(closestRepository("/a/lib/in/x.py", all)).toBe(inner);
  expect(closestRepository("/a/li", all)).toBeNull();
  expect(closestRepository("/a", [])).toBeNull();
});

const folder = fc
  .array(fc.constantFrom("a", "ab", "b"), { minLength: 1, maxLength: 3 })
  .map((parts) => `/${parts.join("/")}`);
const anyName = fc.constantFrom("x", "y", "z");
const anyPackage = fc.record({
  language: fc.constantFrom<Language>("python", "rust"),
  name: fc.option(anyName),
  path: folder,
  needs: fc.array(fc.record({ name: anyName, path: fc.option(folder) }), {
    maxLength: 4,
  }),
});
const anyFacts = fc.uniqueArray(
  fc.record({
    repository: folder.map((path) => repositoryAt(path)),
    packages: fc.array(anyPackage, { maxLength: 4 }),
  }),
  { selector: ({ repository }) => repository.id, maxLength: 6 },
);

test("links are the same in any order, each once, and none to itself", async () => {
  await fc.assert(
    fc.property(
      anyFacts.chain((all) =>
        fc.tuple(
          fc.constant(all),
          fc.shuffledSubarray(all, { minLength: all.length }),
        ),
      ),
      ([all, shuffled]) => {
        const links = findLinks(all);
        const turned = shuffled.map(({ repository, packages }) => ({
          repository,
          packages: packages
            .map((each) => ({ ...each, needs: each.needs.toReversed() }))
            .reverse(),
        }));
        expect(findLinks(turned)).toEqual(links);
        const pairs = links.map(({ from, to }) => `${from} ${to}`);
        expect(new Set(pairs).size).toBe(pairs.length);
        const ids = all.map(({ repository }) => repository.id);
        for (const { from, to } of links) {
          expect(from).not.toBe(to);
          expect(ids).toEqual(expect.arrayContaining([from, to]));
        }
      },
    ),
  );
});

test("dependents are all that reach a repository, none of them farther first", async () => {
  const id = fc.constantFrom<string>("a", "b", "c", "d", "e");
  const links = fc.array(fc.tuple(id, id).map(([from, to]) => link(from, to)));
  await fc.assert(
    fc.property(links, id, (links, start) => {
      const steps = new Map([[start, 0]]);
      for (let turn = 1; turn <= 5; turn += 1) {
        for (const { from, to } of links) {
          if (steps.get(to) === turn - 1 && !steps.has(from)) {
            steps.set(from, turn);
          }
        }
      }
      steps.delete(start);
      const found = dependentsOf(links, start);
      expect(found.toSorted()).toEqual([...steps.keys()].sort());
      const distances = found.map((each) => steps.get(each) as number);
      expect(distances).toEqual(distances.toSorted((a, b) => a - b));
      expect(dependentsOf(links.toReversed(), start)).toEqual(found);
    }),
  );
});
