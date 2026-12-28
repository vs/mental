import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import * as fc from "fast-check";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { dispatch } from "../desktop/dispatch.ts";
import { isWriting } from "../desktop/files/atomic.ts";
import { desktopHandlers, type Windows } from "../desktop/handlers.ts";
import { WorkspaceStore } from "../desktop/workspaces.ts";
import {
  MOST_SAVED_FOLDERS,
  MOST_SAVED_PLACES,
  MOST_SAVED_TABS,
  type Reply,
  type Result,
  type ViewState,
} from "../host/contract.ts";
import { makeFixture } from "./support/fixture.ts";
import { REAL_SYSTEM_MS } from "./support/limits.ts";
import { standInWindows } from "./support/stand-in-windows.ts";
import {
  closedSidebar,
  openTree,
  savedStates,
  savedTab,
  stateOf,
} from "./support/view-state.ts";
import { systemError } from "./support/work-folder.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });
vi.mock("node:fs/promises", { spy: true });

let data: string;
let store: WorkspaceStore;
let workspace: string;
let repository: string;
/** Tells the app that the main window closes. */
let closeMain: () => void;
let ask: (name: string, params: object) => Promise<Reply<unknown>>;
const send = vi.fn<Windows["send"]>();

beforeEach(async () => {
  const fixture = await makeFixture();
  onTestFinished(async () => {
    vi.mocked(writeFile).mockReset();
    vi.mocked(readFile).mockReset();
    vi.mocked(rename).mockReset();
    vi.mocked(rm).mockReset();
    vi.unstubAllEnvs();
    await vi.waitFor(() => expect(isWriting()).toBe(false));
    await fixture.remove();
  });
  vi.stubEnv("SHELL", "/usr/bin/false");
  data = join(fixture.root, "data");
  send.mockReset();
  store = new WorkspaceStore(data);
  workspace = (await store.create("Work")).id;
  repository = (await store.add(workspace, fixture.shared)).id;
  await store.open(workspace);
  startApp();
});

function startApp(): void {
  const closing: (() => void)[] = [];
  const windows = standInWindows({
    send,
    onMainClosed: (listener) => void closing.push(listener),
  });
  const { handlers, stop } = desktopHandlers(store, windows);
  onTestFinished(stop);
  closeMain = () => {
    for (const tell of closing) tell();
  };
  ask = (name, params) => dispatch(handlers, name, params);
}

/** What the next start of the app has of this one. */
async function startAgain(): Promise<void> {
  store = new WorkspaceStore(data);
  await store.openLast();
  startApp();
}

const pathOf = (id = workspace) => join(data, "view-states", `${id}.json`);
const onDisk = async (id?: string) =>
  JSON.parse(await readFile(pathOf(id), "utf8").catch(() => "null"));
const save = (state: ViewState, id = workspace) =>
  ask("view.save", { workspace: id, state });
const read = (id = workspace) => ask("view.read", { workspace: id });
const saved = (state: ViewState | null) => ({ ok: true, value: state });
const at = (line: number) =>
  stateOf([{ ...savedTab(repository, "a.py"), line }]);

async function problems(): Promise<string[]> {
  const reply = (await ask("workspace.list", {})) as Reply<
    Result<"workspace.list">
  >;
  return reply.ok
    ? reply.value.problems.map(({ message }) => message)
    : [reply.error.message];
}

test("a state is read as it was saved, now and at the next start", async () => {
  expect(await read()).toEqual(saved(null));
  expect(await save(at(3))).toEqual({ ok: true });
  expect(await read()).toEqual(saved(at(3)));
  await vi.waitFor(async () => expect(await onDisk()).toEqual(at(3)));
  await startAgain();
  expect(await read()).toEqual(saved(at(3)));
  expect(await problems()).toEqual([]);
});

test("no tab open is a state too", async () => {
  await save(stateOf([]));
  await vi.waitFor(async () => expect(await onDisk()).toEqual(stateOf([])));
  await startAgain();
  expect(await read()).toEqual(saved(stateOf([])));
});

test("each workspace has a state of its own", async () => {
  const other = (await store.create("Other")).id;
  await Promise.all([save(at(1)), save(at(2), other), save(at(3))]);
  await vi.waitFor(async () => {
    expect(await onDisk()).toEqual(at(3));
    expect(await onDisk(other)).toEqual(at(2));
  });
  await startAgain();
  expect([await read(), await read(other)]).toEqual([
    saved(at(3)),
    saved(at(2)),
  ]);
});

test("the last of several states is the one that stays", async () => {
  const held = Promise.withResolvers<void>();
  const disk =
    await vi.importActual<typeof import("node:fs/promises")>(
      "node:fs/promises",
    );
  vi.mocked(writeFile).mockImplementationOnce(async (...given) => {
    await held.promise;
    return disk.writeFile(...given);
  });
  for (const line of [1, 2, 3]) await save(at(line));
  held.resolve();
  await vi.waitFor(async () => expect(await onDisk()).toEqual(at(3)));
});

test("a removed workspace leaves no state, and a late save writes none", async () => {
  await save(at(1));
  await vi.waitFor(async () => expect(await onDisk()).toEqual(at(1)));
  expect(await ask("workspace.remove", { workspace })).toMatchObject({
    ok: true,
  });
  expect(await save(at(2))).toMatchObject({
    ok: false,
    error: { category: "not-found" },
  });
  closeMain();
  expect(await readdir(join(data, "view-states"))).toEqual([]);
  expect(await read()).toMatchObject({ ok: false });
});

test("a workspace that never saved a state is removed too", async () => {
  expect(await ask("workspace.remove", { workspace })).toEqual({ ok: true });
});

test("a removal waits for the write under way, and says what it can't delete", async () => {
  const held = Promise.withResolvers<void>();
  vi.mocked(writeFile).mockImplementationOnce(() => held.promise);
  await save(at(1));
  const removed = ask("workspace.remove", { workspace });
  await vi.waitFor(async () =>
    expect(await readdir(join(data, "workspaces"))).toEqual([]),
  );
  vi.mocked(rename).mockResolvedValueOnce();
  vi.mocked(rm).mockRejectedValueOnce(systemError("EACCES"));
  held.resolve();
  expect(await removed).toEqual({
    ok: false,
    error: {
      category: "unavailable",
      message: `The workspace is removed, but the file that notes which files were open in it, ${pathOf()}, can't be deleted: Error: EACCES: injected. Delete it yourself.`,
    },
  });
});

test("a failing write is told once, for its workspace, and tried again", async () => {
  const log = vi.spyOn(console, "error").mockReturnValue();
  onTestFinished(() => log.mockRestore());
  const other = (await store.create("Other")).id;
  const disk =
    await vi.importActual<typeof import("node:fs/promises")>(
      "node:fs/promises",
    );
  vi.mocked(rename).mockImplementation((from, to) =>
    dirname(`${to}`).endsWith("view-states")
      ? Promise.reject(systemError("ENOSPC"))
      : disk.rename(from, to),
  );
  await save(at(1));
  await vi.waitFor(async () => expect(await problems()).toHaveLength(1));
  expect((await problems())[0]).toMatch(/view-states.*ENOSPC: injected/);
  expect(await ask("workspace.list", {})).toMatchObject({
    value: { problems: [{ category: "validation" }] },
  });
  expect(send.mock.calls).toEqual([
    ["workspace.changed", { dropped: [], located: [] }],
  ]);
  await save(at(2));
  expect(await read()).toEqual(saved(at(2)));
  await store.open(other);
  expect(await problems()).toEqual([]);
  await save(at(7), other);
  await vi.waitFor(async () => expect(await problems()).toHaveLength(1));
  expect(log).toHaveBeenCalledTimes(2);

  vi.mocked(rename).mockReset();
  closeMain();
  await vi.waitFor(async () => {
    expect(await onDisk()).toEqual(at(2));
    expect(await onDisk(other)).toEqual(at(7));
  });
  await vi.waitFor(async () => expect(await problems()).toEqual([]));
});

test.each([
  ["cut short", '{"format": 1, "tabs": ['],
  ["of a newer app", '{"format": 2}'],
  ["not UTF-8", Buffer.from([0xff])],
])(
  "a file that is %s is told, and stays until the next change",
  async (_, text) => {
    await mkdir(join(data, "view-states"));
    await writeFile(pathOf(), text);
    expect(await read()).toEqual(saved(null));
    expect(send).toHaveBeenCalledWith("workspace.changed", {
      dropped: [],
      located: [],
    });
    const [problem, ...others] = await problems();
    expect(others).toEqual([]);
    expect(problem).toMatch(
      /^The app can't tell which files were open in the workspace, since .*\.json can't be read:\n.*\nOpen a file, and the app writes the file again\.$/s,
    );
    const reply = (await ask("workspace.list", {})) as Reply<
      Result<"workspace.list">
    >;
    expect(reply).toMatchObject({
      value: {
        found: [{ id: workspace, repositories: [{ id: repository }] }],
        problems: [{ category: "validation" }],
      },
    });
    expect(await readFile(pathOf())).toEqual(Buffer.from(text));
    await save(at(4));
    await vi.waitFor(async () => expect(await problems()).toEqual([]));
    expect(await onDisk()).toEqual(at(4));
  },
);

/** The disk answers for the state as `answer` does, and as ever otherwise. */
async function stateIsReadBy(answer: () => Promise<unknown>): Promise<void> {
  const disk =
    await vi.importActual<typeof import("node:fs/promises")>(
      "node:fs/promises",
    );
  vi.mocked(readFile).mockImplementation(((path: string, how: never) =>
    path === pathOf() ? answer() : disk.readFile(path, how)) as never);
}

test.each(["EIO", "EMFILE", "EACCES"])(
  "a state that the disk refuses with %s for now is told, and stays",
  async (code) => {
    await save(at(6));
    await vi.waitFor(async () => expect(await onDisk()).toEqual(at(6)));
    await startAgain();
    await stateIsReadBy(async () => {
      throw systemError(code);
    });
    expect(await read()).toEqual({
      ok: false,
      error: {
        category: "unavailable",
        message: `The app can't tell which files were open in the workspace, since ${pathOf()} can't be read:\nError: ${code}: injected\nIt tries again every few seconds, and until then it saves nothing that you open in this workspace. If the file can't be read for good, delete it: the app then writes it again.`,
      },
    });
    expect(await problems()).toEqual([]);
    vi.mocked(readFile).mockReset();
    expect(await onDisk()).toEqual(at(6));
    expect(await read()).toEqual(saved(at(6)));
  },
);

test("a slow disk is waited for", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => void vi.useRealTimers());
  const asked = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<Buffer>();
  await stateIsReadBy(() => {
    asked.resolve();
    return answer.promise;
  });
  const reading = read();
  await asked.promise;
  await vi.advanceTimersByTimeAsync(60_000);
  answer.resolve(Buffer.from(JSON.stringify(at(7))));
  expect(await reading).toEqual(saved(at(7)));
  expect(await problems()).toEqual([]);
});

test("a state that is saved tells the page nothing", async () => {
  await save(at(1));
  await vi.waitFor(async () => expect(await onDisk()).toEqual(at(1)));
  await vi.waitFor(() => expect(isWriting()).toBe(false));
  await save(at(2));
  await vi.waitFor(async () => expect(await onDisk()).toEqual(at(2)));
  await vi.waitFor(() => expect(isWriting()).toBe(false));
  expect(send).not.toHaveBeenCalled();
});

test("a crash between two writes leaves the state before", async () => {
  await save(at(1));
  await vi.waitFor(async () => expect(await onDisk()).toEqual(at(1)));
  const crash = Promise.withResolvers<void>();
  onTestFinished(() => crash.resolve());
  vi.mocked(rename).mockReturnValueOnce(crash.promise);
  await save(at(2));
  await vi.waitFor(async () =>
    expect(await readdir(join(data, "view-states"))).toHaveLength(2),
  );
  await startAgain();
  expect(await read()).toEqual(saved(at(1)));
});

const many = (length: number, one = savedTab("", "")) =>
  Array.from({ length }, (_, index) => ({
    ...one,
    repository,
    path: `${index}.py`,
  }));

test.each([
  ["tabs", MOST_SAVED_TABS],
  ["history", MOST_SAVED_PLACES],
] as const)("as many %s are saved as the limit says", async (what, most) => {
  const { lasting, ...place } = savedTab(repository, "");
  const held = (length: number) => ({
    ...stateOf([]),
    ...(what === "tabs"
      ? { tabs: many(length), active: 0 }
      : { history: { places: many(length, place as never), at: length - 1 } }),
  });
  expect(await save(held(most - 1))).toEqual({ ok: true });
  expect(await save(held(most))).toEqual({ ok: true });
  expect(await save(held(most + 1))).toMatchObject({
    ok: false,
    error: { category: "validation" },
  });
  expect(await read()).toEqual(saved(held(most) as ViewState));
});

test.each(["files", "libraries"])(
  "as many open folders of the %s are saved as the limit says",
  async (tree) => {
    const held = (length: number): ViewState => {
      const paths = Array.from({ length }, (_, index) => `folder${index}`);
      const none = { open: false, folders: [] };
      const trees = {
        files: none,
        libraries: none,
        [tree]: openTree(...paths),
      };
      const repositories = { [repository]: trees };
      return { ...stateOf([]), sidebar: { ...closedSidebar, repositories } };
    };
    expect(await save(held(MOST_SAVED_FOLDERS - 1))).toEqual({ ok: true });
    expect(await save(held(MOST_SAVED_FOLDERS))).toEqual({ ok: true });
    expect(await save(held(MOST_SAVED_FOLDERS + 1))).toMatchObject({
      ok: false,
      error: { category: "validation" },
    });
    expect(await read()).toEqual(saved(held(MOST_SAVED_FOLDERS)));
  },
);

test("a file from before the sidebar and the focus were kept still opens", async () => {
  const { sidebar: _, sourceHasFocus: __, ...older } = at(1);
  await mkdir(join(data, "view-states"));
  await writeFile(pathOf(), JSON.stringify(older));
  expect(await read()).toEqual(
    saved({ ...at(1), sidebar: closedSidebar, sourceHasFocus: false }),
  );
});

test("a file from before a tab had a view still opens", async () => {
  await mkdir(join(data, "view-states"));
  await writeFile(pathOf(), JSON.stringify(at(1)));
  expect(await read()).toEqual(saved(at(1)));
});

const tabWith = (wrong: object) => ({
  tabs: [{ ...savedTab("", "a.md"), ...wrong }],
});
const sidebarWith = (wrong: object) => ({
  sidebar: { ...closedSidebar, ...wrong },
});
const filesOpen = (repository: string, ...folders: string[]) => ({
  repositories: {
    [repository]: { files: openTree(...folders), libraries: openTree() },
  },
});

test.each([
  ["a sidebar above its top", sidebarWith({ scrollTop: -1 })],
  ["a sidebar scrolled by no number", sidebarWith({ scrollTop: null })],
  ["a folder without a name", sidebarWith(filesOpen(crypto.randomUUID(), ""))],
  ["a folder with a zero", sidebarWith(filesOpen(crypto.randomUUID(), "a\0"))],
  ["a repository without an ID", sidebarWith(filesOpen("shared", "a"))],
  ["no such view", tabWith({ view: "map" })],
  ["a page above its top", tabWith({ topLine: -0.1 })],
  ["a page at no line", tabWith({ topLine: null })],
  ["half a sidebar", { sidebar: { shown: false } }],
  ["an active tab that isn't there", { active: 1 }],
  ["a tab twice", { tabs: [0, 1].map(() => savedTab("", "a.py")) }],
  ["a place that isn't there", { history: { places: [], at: 0 } }],
  ["a place before the first", { history: { places: [], at: -2 } }],
  ["the text of a file", { text: "secret" }],
])("a state with %s isn't accepted", async (_, wrong) => {
  const named = JSON.parse(
    JSON.stringify(wrong).replaceAll(
      '"repository":""',
      `"repository":"${repository}"`,
    ),
  );
  const state = { ...at(1), ...named };
  expect(await save(state)).toMatchObject({
    ok: false,
    error: { category: "validation" },
  });
});

test("any state within the limits is read as it was saved", async () => {
  await fc.assert(
    fc.asyncProperty(savedStates, async (state) => {
      expect(await save(state)).toEqual({ ok: true });
      closeMain();
      await vi.waitFor(async () => expect(await onDisk()).toEqual(state));
      await startAgain();
      expect(await read()).toEqual(saved(state));
    }),
    { numRuns: 40 },
  );
});

test("any file in its place gives a state or a problem", async () => {
  await mkdir(join(data, "view-states"));
  const text = fc.oneof(
    fc.uint8Array(),
    fc.json(),
    savedStates.chain((state) =>
      fc
        .tuple(fc.constantFrom(...Object.keys(state)), fc.jsonValue())
        .map(([key, value]) => JSON.stringify({ ...state, [key]: value })),
    ),
  );
  await fc.assert(
    fc.asyncProperty(text, async (bytes) => {
      await writeFile(pathOf(), bytes);
      await startAgain();
      const reply = (await read()) as { ok: true; value: ViewState | null };
      expect(reply.ok).toBe(true);
      expect(await problems()).toHaveLength(reply.value === null ? 1 : 0);
    }),
    { numRuns: 60 },
  );
});
