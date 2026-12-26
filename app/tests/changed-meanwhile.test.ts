import type * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { dispatch } from "../desktop/dispatch.ts";
import { Failure } from "../desktop/failure.ts";
import { awaitWatches, watchRepository } from "../desktop/files/watch.ts";
import { desktopHandlers } from "../desktop/handlers.ts";
import { WorkspaceStore } from "../desktop/workspaces.ts";
import type { Links, Workspace } from "../host/contract.ts";
import { type Fixture, makeFixture } from "./support/fixture.ts";
import { REAL_SYSTEM_MS, SYSTEM_WAIT } from "./support/limits.ts";
import { silentFolders } from "./support/silent-folders.ts";
import {
  expectEnded,
  standIn,
  startedByAnother,
  waitWhile,
} from "./support/stand-in.ts";
import { standInWindows } from "./support/stand-in-windows.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

vi.mock("node:fs/promises", { spy: true });
vi.mock("../desktop/files/watch.ts", { spy: true });

const BRIEF_MS = 200;
/** macOS checks a program that is new before it runs it. */
const STARTING = { timeout: 5_000 };

const disk = await vi.importActual<typeof fs>("node:fs/promises");
let silent: Awaited<ReturnType<typeof silentFolders>>;

/** Holds the programs the app finds: it asks the shell for PATH once. */
let programs: string;
let fixture: Fixture;

beforeAll(async () => {
  programs = await disk.realpath(
    await disk.mkdtemp(join(tmpdir(), "mental-programs-")),
  );
  await leavesMark(
    "shell",
    `printf '\\0PATH=%s\\0' '${programs}:/usr/bin:/bin'`,
  );
  await leavesMark("cargo", `cat '${programs}/metadata'`);
  await leavesMark("rustc", "echo /nowhere");
  const metadata = {
    packages: [],
    workspace_members: [],
    resolve: { nodes: [] },
  };
  await disk.writeFile(join(programs, "metadata"), JSON.stringify(metadata));
});

afterAll(() => disk.rm(programs, { recursive: true }));

beforeEach(async () => {
  // A real watch blocks a test for as long as macOS is busy.
  vi.mocked(watchRepository).mockReturnValue(() => {});
  vi.mocked(awaitWatches).mockReturnValue();
  silent = await silentFolders();
  vi.stubEnv("SHELL", join(programs, "shell"));
  await disk.writeFile(join(programs, "marks"), "");
  fixture = await makeFixture();
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await fixture.remove();
});

/** Writes a program that marks where it runs, then waits while it is held. */
function leavesMark(name: string, body: string): Promise<string> {
  return standIn(
    join(programs, name),
    `echo "${name} $PWD" >> '${programs}/marks'
${waitWhile(`-e '${programs}/held-${name}'`, programs)}
${body}`,
  );
}

/** The programs that ran, with the folder of each. */
async function marks(): Promise<string[]> {
  const text = await disk.readFile(join(programs, "marks"), "utf8");
  return text.split("\n").filter((mark) => mark !== "");
}

/** Those the shell isn't among, which only the first test to need it asks. */
async function marksOfTools(): Promise<string[]> {
  return (await marks()).filter((mark) => !mark.startsWith("shell "));
}

/** Keeps a program from ending, and gives what lets it. */
async function hold(name: string): Promise<() => Promise<void>> {
  const held = join(programs, `held-${name}`);
  await disk.writeFile(held, "");
  onTestFinished(() => disk.rm(held, { force: true }));
  return () => disk.rm(held);
}

test("a program that is held ends with what started it", async () => {
  await hold("rustc");
  const path = join(programs, "rustc");
  const { starter, pid } = await startedByAnother(path, fixture.tool);
  await vi.waitFor(async () => expect(await marks()).toHaveLength(1), STARTING);
  starter.kill();
  await expectEnded(pid);
});

/** Makes a folder leave questions open, after those it still answers. */
function silence(folder: string, answered = 0) {
  const volume = Promise.withResolvers<string>();
  const questions = vi.fn(() =>
    questions.mock.calls.length > answered
      ? volume.promise
      : disk.realpath(folder),
  );
  silent.set(folder, questions);
  return {
    asked: () => questions.mock.calls.length - answered,
    answer: () => {
      silent.delete(folder);
      volume.resolve(folder);
    },
  };
}

async function opened(folderLimitMs?: number) {
  const store = new WorkspaceStore(join(fixture.root, "data"), folderLimitMs);
  const { id: workspace } = await store.create("Services");
  const picked = { folder: "" };
  const send = vi.fn();
  const { handlers, stop } = desktopHandlers(
    store,
    standInWindows({ send, pickFolder: async () => picked.folder }),
  );
  onTestFinished(stop);
  return {
    store,
    workspace,
    send,
    ask: (name: string, params: object) => dispatch(handlers, name, params),
    pick: (folder: string) => {
      picked.folder = folder;
    },
    repositories: async () =>
      ((await store.list()).found[0] as Workspace).repositories,
  };
}

test("trust given to the folder shown isn't given to the one located meanwhile", async () => {
  const { base, tool } = fixture;
  const { store, workspace, send, ask, pick, repositories } = await opened();
  const { id: repository } = await store.link(workspace, base);
  // The new folder is asked for its canonical path, then described.
  const volume = silence(tool, 1);
  pick(tool);
  const located = ask("workspace.locate", { repository });
  await expect.poll(volume.asked, SYSTEM_WAIT).toBe(1);
  expect(send).toHaveBeenCalledExactlyOnceWith("workspace.changed", {
    unlinked: [],
    located: [repository],
  });
  expect(await ask("workspace.trust", { repository, path: base })).toEqual({
    ok: false,
    error: {
      category: "not-found",
      message: `The repository was located at ${tool} meanwhile, so nothing was done for ${base}. Check that this is the folder you mean, then try again.`,
    },
  });
  volume.answer();
  await located;
  expect(await repositories()).toMatchObject([{ path: tool, trusted: false }]);
  expect(send).toHaveBeenCalledTimes(1);
  await ask("workspace.trust", { repository, path: tool });
  expect(await repositories()).toMatchObject([{ path: tool, trusted: true }]);
});

/** Trusts the Rust repository, beside one that `silence` can hold up. */
async function openedWithTool() {
  const app = await opened();
  const { store, workspace, ask, pick } = app;
  await store.link(workspace, fixture.shared);
  const { id: repository } = await store.link(workspace, fixture.tool);
  await store.trust(repository, fixture.tool);
  const unlink = () => ask("workspace.unlink", { repository });
  const locateAt = async (folder: string) => {
    pick(folder);
    await ask("workspace.locate", { repository });
  };
  return {
    ...app,
    repository,
    unlink,
    relink: async () => {
      await unlink();
      pick(fixture.tool);
      await ask("workspace.link", { workspace });
    },
    locate: () => locateAt(fixture.base),
    "locate and trust": async () => {
      await locateAt(fixture.base);
      await ask("workspace.trust", { repository, path: fixture.base });
    },
    "locate away and back": async () => {
      await locateAt(fixture.base);
      await locateAt(fixture.tool);
    },
  };
}

const withoutLinks = { ok: true, value: { found: [], problems: [] } };

// First, since the app asks the shell only once.
test("Cargo doesn't start where trust ended while the shell was asked", async () => {
  const { workspace, ask, unlink } = await openedWithTool();
  const release = await hold("shell");
  const links = ask("links.list", { workspace });
  await expect.poll(marks, STARTING).toHaveLength(1);
  await unlink();
  await release();
  expect(await links).toMatchObject({ ok: true, value: { found: [] } });
  expect(await marks()).toEqual([expect.stringMatching(/^shell /)]);
});

test.each(["unlink", "relink", "locate"] as const)(
  "no Cargo runs in a repository after %s while others are described",
  async (change) => {
    const app = await openedWithTool();
    const { workspace, ask } = app;
    const volume = silence(fixture.shared);
    const links = ask("links.list", { workspace });
    await expect.poll(volume.asked, SYSTEM_WAIT).toBe(1);
    await app[change]();
    volume.answer();
    expect(await links).toEqual(withoutLinks);
    expect(await marks()).toEqual([]);
  },
);

test.each([
  "unlink",
  "locate",
  "locate and trust",
  "locate away and back",
] as const)(
  "no rustc runs in a repository after %s while Cargo ran",
  async (change) => {
    const app = await openedWithTool();
    const { ask, repository } = app;
    const release = await hold("cargo");
    const libraries = ask("libraries.list", { repository });
    await expect
      .poll(marksOfTools, STARTING)
      .toEqual([`cargo ${fixture.tool}`]);
    await app[change]();
    await release();
    expect(await libraries).toMatchObject({ ok: true });
    expect(await marksOfTools()).toEqual([`cargo ${fixture.tool}`]);
  },
);

test("a repository located while its folder was asked has no links from there", async () => {
  const { base, shared } = fixture;
  const { store, workspace } = await opened();
  const { id } = await store.link(workspace, shared);
  const volume = silence(shared);
  const found = store.repositoriesOf(workspace);
  await expect.poll(volume.asked, SYSTEM_WAIT).toBe(1);
  await store.locate(id, base, async () => {});
  volume.answer();
  expect(await found).toEqual([]);
});

test("a folder that doesn't answer is neither followed nor waited for again", async () => {
  const { shared, tool } = fixture;
  const { store, workspace, ask } = await opened(BRIEF_MS);
  await store.link(workspace, shared);
  await store.link(workspace, tool);
  vi.mocked(watchRepository).mockClear();
  silence(shared);
  expect(await ask("links.list", { workspace })).toEqual(withoutLinks);
  const watched = vi.mocked(watchRepository).mock.calls.map(([path]) => path);
  expect(watched).toContain(tool);
  expect(watched).not.toContain(shared);
});

test("a repository whose watch ended is watched again where it is located", async () => {
  const { workspace, ask, locate } = await openedWithTool();
  const message = "No more.";
  vi.mocked(watchRepository).mockImplementation((_path, _changed, onEnd) => {
    setImmediate(() =>
      onEnd(new Failure({ category: "unavailable", message })),
    );
    return () => {};
  });
  await ask("links.list", { workspace });
  const problems = async () =>
    ((await ask("links.list", { workspace })) as { value: Links }).value
      .problems;
  await expect.poll(problems, SYSTEM_WAIT).toHaveLength(2);
  vi.mocked(watchRepository).mockReturnValue(() => {});
  await locate();
  expect(await problems()).toHaveLength(1);
});

test("a search for links that ends late follows nothing for a workspace left", async () => {
  const { shared, tool } = fixture;
  const { store, workspace, ask } = await opened();
  await store.link(workspace, shared);
  await store.link(workspace, tool);
  const { id: other } = await store.create("Other");
  vi.mocked(watchRepository).mockClear();
  const volume = silence(shared);
  const late = ask("links.list", { workspace });
  await expect.poll(volume.asked, SYSTEM_WAIT).toBe(1);
  await ask("links.list", { workspace: other });
  volume.answer();
  expect(await late).toEqual(withoutLinks);
  expect(watchRepository).not.toHaveBeenCalled();
});
