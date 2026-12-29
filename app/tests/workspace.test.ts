import {
  chmod,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { userInfo } from "node:os";
import { basename, join } from "node:path";
import { setImmediate } from "node:timers/promises";
import * as fc from "fast-check";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { desktopHandlers } from "../desktop/handlers.ts";
import { WorkspaceStore } from "../desktop/workspaces.ts";
import type { PageName } from "../host/contract.ts";
import { type Fixture, makeFixture } from "./support/fixture.ts";
import { REAL_SYSTEM_MS, SYSTEM_WAIT } from "./support/limits.ts";
import { assertOnDisk } from "./support/on-disk.ts";
import { standInWindows } from "./support/stand-in-windows.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

vi.mock("node:fs/promises", { spy: true });

const WORKSPACE_ID = "0b9f3c52-6a0e-4d0b-9d0e-3f6f3f1f7a10";
const FOLDER_ID = "5d2c1f86-2b1c-4b57-8a53-9f0a4f0c2e21";
const UNKNOWN_ID = "11111111-1111-4111-8111-111111111111";

let fixture: Fixture;
let data: string;
let store: WorkspaceStore;

beforeEach(async () => {
  fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
  data = join(fixture.root, "data");
  store = new WorkspaceStore(data);
});

async function listing(folder: string): Promise<string[]> {
  const paths = await readdir(folder, { recursive: true });
  return Promise.all(
    paths.sort().map(async (path) => {
      const { size, mtimeMs } = await stat(join(folder, path));
      return `${path} ${size} ${mtimeMs}`;
    }),
  );
}

async function onlyWorkspace(from = store) {
  const { found, problems } = await from.list();
  expect(problems).toEqual([]);
  expect(found).toHaveLength(1);
  return found[0];
}

function workspaceFile(id: string): string {
  return join(data, "workspaces", `${id}.json`);
}

async function storeFile(id: string, content: string | Uint8Array) {
  await mkdir(join(data, "workspaces"), { recursive: true });
  await writeFile(workspaceFile(id), content);
}

const validFile = {
  format: 1,
  id: WORKSPACE_ID,
  name: "Work",
  folders: [{ id: FOLDER_ID, path: "/nowhere/shared", trusted: false }],
};

test("F1 remembers added folders", async () => {
  const before = [
    await listing(fixture.svcLive),
    await listing(fixture.shared),
  ];
  const { id } = await store.create("Work");
  const live = await store.add(id, fixture.svcLive);
  const shared = await store.add(id, fixture.shared);

  const restarted = new WorkspaceStore(data);
  expect(await onlyWorkspace(restarted)).toEqual({
    id,
    name: "Work",
    repositories: [live, shared],
  });
  expect(live).toMatchObject({ name: "svc-live", path: fixture.svcLive });
  expect(shared).toMatchObject({ name: "shared", path: fixture.shared });
  expect([
    await listing(fixture.svcLive),
    await listing(fixture.shared),
  ]).toEqual(before);

  const moved = join(fixture.root, "moved");
  await rename(fixture.shared, moved);
  expect((await onlyWorkspace(restarted))?.repositories).toEqual([
    live,
    { ...shared, languages: [], state: "missing" },
  ]);

  const located = {
    ...shared,
    name: "moved",
    path: moved,
    shownPath: moved,
    state: "present",
  };
  expect(await restarted.locate(shared.id, moved)).toEqual(located);
  expect((await onlyWorkspace(restarted))?.repositories).toEqual([
    live,
    located,
  ]);
});

/** Adds a new folder at that place, and gives its path as it is shown. */
async function shownAt(place: string): Promise<string> {
  const path = join(fixture.root, place);
  await mkdir(path, { recursive: true });
  const { id } = await store.create("Work");
  const added = await store.add(id, path);
  expect(added.path).toBe(path);
  expect((await onlyWorkspace())?.repositories).toEqual([added]);
  return added.shownPath;
}

async function homeAt(home: string): Promise<void> {
  await mkdir(join(fixture.root, "users/a"), { recursive: true });
  vi.stubEnv("HOME", home);
  onTestFinished(() => void vi.unstubAllEnvs());
  store = new WorkspaceStore(data);
}

describe("the home folder is shown as a tilde", () => {
  test.each([
    ["users/a/code/shared", "~/code/shared"],
    ["users/a", "~"],
  ])("%s is %s", async (place, shown) => {
    await homeAt(join(fixture.root, "users/a"));
    expect(await shownAt(place)).toBe(shown);
  });

  test("a folder whose name only starts like the home folder's is shown in full", async () => {
    await homeAt(join(fixture.root, "users/a"));
    expect(await shownAt("users/ab")).toBe(join(fixture.root, "users/ab"));
  });

  test("a home folder reached through a symbolic link counts", async () => {
    const link = join(fixture.root, "me");
    await symlink(join(fixture.root, "users/a"), link);
    await homeAt(link);
    expect(await shownAt("users/a/shared")).toBe("~/shared");
  });

  test("without HOME, the account's home folder counts", async () => {
    vi.stubEnv("HOME", undefined);
    onTestFinished(() => void vi.unstubAllEnvs());
    store = new WorkspaceStore(data);
    const path = join(userInfo().homedir, "no such folder", "shared");
    await storeFile(
      WORKSPACE_ID,
      JSON.stringify({
        ...validFile,
        folders: [{ id: FOLDER_ID, path, trusted: false }],
      }),
    );
    expect((await onlyWorkspace())?.repositories).toMatchObject([
      { path, shownPath: "~/no such folder/shared", state: "missing" },
    ]);
  });

  test.each(["", "."])(
    "HOME set to %j isn't the folder that the app was started in",
    async (home) => {
      await homeAt(home);
      const path = await realpath(".");
      const { id } = await store.create("Work");
      expect((await store.add(id, path)).shownPath).toBe(path);
    },
  );

  test.each(["", "users/a", "/", "/no such folder"])(
    "with HOME set to %j, paths are shown in full",
    async (home) => {
      await homeAt(home);
      const path = join(fixture.root, "users/a/shared");
      expect(await shownAt("users/a/shared")).toBe(path);
    },
  );
});

test("a workspace file from when folders were linked opens, and keeps its format", async () => {
  const written = `{
  "format": 1,
  "id": "${WORKSPACE_ID}",
  "name": "Work",
  "folders": [
    {
      "id": "${FOLDER_ID}",
      "path": ${JSON.stringify(fixture.shared)},
      "trusted": true
    }
  ]
}
`;
  await storeFile(WORKSPACE_ID, written);
  expect((await onlyWorkspace(store))?.repositories).toEqual([
    {
      id: FOLDER_ID,
      name: "shared",
      path: fixture.shared,
      shownPath: fixture.shared,
      languages: ["python"],
      state: "present",
      trusted: true,
    },
  ]);
  await store.rename(WORKSPACE_ID, "Play");
  expect(await readFile(workspaceFile(WORKSPACE_ID), "utf8")).toBe(
    written.replace("Work", "Play"),
  );
});

/** One run of the app, with the windows it has open. */
function run(startLimitMs?: number) {
  const windows = new Set<PageName>();
  const shown = vi.fn(async (page: PageName) => void windows.add(page));
  const { handlers, showFirst } = desktopHandlers(
    new WorkspaceStore(data),
    standInWindows({
      show: shown,
      isOpen: (page) => windows.has(page),
      close: (page) => void windows.delete(page),
    }),
    { startLimitMs },
  );
  return { windows, shown, handlers, showFirst };
}

async function openAfterRestart(): Promise<string | null> {
  const { handlers, showFirst } = run();
  await showFirst();
  return (await handlers["workspace.list"]({})).open;
}

test("F17 opens the last workspace", async () => {
  const first = run();
  await first.showFirst();
  expect(first.windows).toEqual(new Set(["manage"]));
  const one = await first.handlers["workspace.create"]({ name: "One" });
  const two = await first.handlers["workspace.create"]({ name: "Two" });
  await first.handlers["workspace.open"]({ workspace: one.id });
  expect(first.windows).toEqual(new Set(["main"]));
  expect(await first.handlers["workspace.list"]({})).toEqual({
    found: [one, two],
    open: one.id,
    problems: [],
  });
  await first.handlers["workspace.switch"]({ workspace: two.id });

  const second = run();
  await second.showFirst();
  expect(second.windows).toEqual(new Set(["main"]));
  expect((await second.handlers["workspace.list"]({})).open).toBe(two.id);
  await second.handlers["workspace.manage"]({});
  await second.handlers["workspace.remove"]({ workspace: two.id });
  expect(second.windows).toEqual(new Set(["manage"]));

  const third = run();
  await third.showFirst();
  expect(third.windows).toEqual(new Set(["manage"]));
  expect(await third.handlers["workspace.list"]({})).toEqual({
    found: [one],
    open: null,
    problems: [],
  });
});

test("Manage Workspaces opens at the folder asked for", async () => {
  const { handlers, shown } = run();
  await handlers["workspace.manage"]({ repository: FOLDER_ID });
  await handlers["workspace.manage"]({});
  expect(shown.mock.calls).toEqual([
    ["manage", FOLDER_ID],
    ["manage", undefined],
  ]);
});

/** A run with two workspaces, the first of them open. */
async function runWithTwo() {
  const { handlers, windows, shown } = run();
  const one = await handlers["workspace.create"]({ name: "One" });
  const two = await handlers["workspace.create"]({ name: "Two" });
  await handlers["workspace.open"]({ workspace: one.id });
  return { handlers, windows, shown, one, two };
}

test("removing another workspace leaves the open one open", async () => {
  const { handlers, windows, two } = await runWithTwo();
  await handlers["workspace.manage"]({});
  await handlers["workspace.remove"]({ workspace: two.id });
  expect(windows).toEqual(new Set(["main", "manage"]));
});

test.each([
  ["in the main window keeps", "workspace.switch", ["main", "manage"]],
  ["in Manage Workspaces closes", "workspace.open", ["main"]],
] as const)(
  "another workspace chosen %s Manage Workspaces",
  async (_, request, left) => {
    const { handlers, windows, two } = await runWithTwo();
    await handlers["workspace.manage"]({});
    await handlers[request]({ workspace: two.id });
    expect(windows).toEqual(new Set(left));
    expect((await handlers["workspace.list"]({})).open).toBe(two.id);
    await handlers["workspace.remove"]({ workspace: two.id });
    expect(windows).toEqual(new Set(["manage"]));
  },
);

test.each([
  ["another workspace leaves the open one", "two", ["main", "manage"]],
  ["the open workspace closes it", "one", ["manage"]],
] as const)(
  "with an unreadable record of the last workspace, removing %s",
  async (_, removed, left) => {
    const { handlers, windows, ...made } = await runWithTwo();
    await handlers["workspace.manage"]({});
    await writeFile(lastFile(), "{");
    await handlers["workspace.remove"]({ workspace: made[removed].id });
    expect(windows).toEqual(new Set(left));
    const { open, problems } = await handlers["workspace.list"]({});
    expect(open).toBe(removed === "one" ? null : made.one.id);
    expect(problems).toEqual([
      expect.objectContaining({
        message: expect.stringContaining(lastFile()),
      }),
    ]);
  },
);

test("a start whose disk doesn't answer in time says so and opens nothing later", async () => {
  const { shown, showFirst } = run(50);
  const { promise: held, resolve: answer } = Promise.withResolvers<false>();
  const openLast = vi
    .spyOn(WorkspaceStore.prototype, "openLast")
    .mockReturnValue(held);
  onTestFinished(() => openLast.mockRestore());
  await expect(showFirst()).rejects.toThrow(
    "The first window didn't open within 0.05 s. The disk that holds the app or its data folder may not answer: connect it again or eject it, then start the app again.",
  );
  answer(false);
  await held;
  await setImmediate();
  expect(shown).not.toHaveBeenCalled();
});

test("a workspace removed while it is opened leaves Manage Workspaces", async () => {
  const { handlers, windows, shown, two } = await runWithTwo();
  await handlers["workspace.manage"]({});
  const { promise: held, resolve: release } = Promise.withResolvers<void>();
  shown.mockImplementationOnce(async (page) => {
    windows.add(page);
    await held;
  });
  const opening = handlers["workspace.open"]({ workspace: two.id });
  await expect.poll(() => shown.mock.lastCall, SYSTEM_WAIT).toEqual(["main"]);
  await handlers["workspace.remove"]({ workspace: two.id });
  release();
  await opening;
  expect(windows).toEqual(new Set(["manage"]));
});

test("the workspace the app started with is the open one", async () => {
  const { one } = await runWithTwo();
  const { handlers, windows, showFirst } = run();
  await showFirst();
  await writeFile(lastFile(), "{");
  await handlers["workspace.remove"]({ workspace: one.id });
  expect(windows).toEqual(new Set(["manage"]));
});

test.each([
  ["opening a workspace", "workspace.open", "manage"],
  ["removing the open workspace", "workspace.remove", "main"],
] as const)(
  "%s leaves the old window when the new one can't be shown",
  async (_, request, old) => {
    const { handlers, windows, shown, one } = await runWithTwo();
    windows.clear();
    windows.add(old);
    shown.mockRejectedValueOnce(new Error("ERR_FAILED"));
    const asked = handlers[request]({ workspace: one.id });
    await expect(asked).rejects.toThrow("ERR_FAILED");
    expect(windows).toEqual(new Set([old]));
  },
);

const lastFile = () => join(data, "last-workspace.json");

test.each<[string, (id: string) => Promise<unknown>, string]>([
  ["isn't JSON", () => writeFile(lastFile(), "{"), "validation"],
  ["isn't UTF-8", () => writeFile(lastFile(), notUtf8), "validation"],
  [
    "names no ID",
    () => writeFile(lastFile(), '{"format":1,"workspace":"../x"}'),
    "validation",
  ],
  [
    "has format 2",
    (id) => writeFile(lastFile(), JSON.stringify({ format: 2, workspace: id })),
    "validation",
  ],
  [
    "has an unknown field",
    (id) =>
      writeFile(
        lastFile(),
        JSON.stringify({ format: 1, workspace: id, name: "Work" }),
      ),
    "validation",
  ],
  ["can't be opened", () => chmod(lastFile(), 0), "unavailable"],
])(
  "a record of the last workspace that %s opens Manage Workspaces and says so",
  async (_, spoil, category) => {
    const { id } = await store.create("Work");
    await store.open(id);
    await spoil(id);
    const { windows, handlers, showFirst } = run();
    await showFirst();
    expect(windows).toEqual(new Set(["manage"]));
    const { found, open, problems } = await handlers["workspace.list"]({});
    expect(found).toHaveLength(1);
    expect(open).toBeNull();
    expect(problems).toEqual([
      { category, message: expect.stringContaining(lastFile()) },
    ]);
    expect(problems[0]?.message).toMatch(/Open a workspace/);

    await handlers["workspace.open"]({ workspace: id });
    const list = { found, open: id, problems: [] };
    expect(await handlers["workspace.list"]({})).toEqual(list);
    expect(await openAfterRestart()).toBe(id);
  },
);

test("any JSON for the last workspace is its record or one problem", async () => {
  await mkdir(data, { recursive: true });
  const record = fc.record({
    format: fc.oneof(fc.constant(1), fc.jsonValue()),
    workspace: fc.oneof(fc.uuid(), fc.jsonValue()),
  });
  const valid = {
    format: 1,
    workspace: expect.stringMatching(
      /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/,
    ),
  };
  const message = expect.stringContaining(lastFile());
  await assertOnDisk(
    fc.asyncProperty(fc.oneof(fc.jsonValue(), record), async (value) => {
      await writeFile(lastFile(), JSON.stringify(value));
      const { problems } = await store.list();
      if (problems.length === 0) {
        expect(value).toEqual(valid);
      } else {
        expect(value).not.toEqual(valid);
        expect(problems).toEqual([{ category: "validation", message }]);
      }
    }),
    { numRuns: 300 },
  );
});

test("a folder where the last workspace is noted is said to be moved away", async () => {
  const { id } = await store.create("Work");
  await mkdir(join(lastFile(), "kept"), { recursive: true });
  const { windows, handlers, showFirst } = run();
  await showFirst();
  expect(windows).toEqual(new Set(["manage"]));
  const { open, problems } = await handlers["workspace.list"]({});
  expect(open).toBeNull();
  const inTheWay = {
    category: "unavailable",
    message: `${lastFile()} is a folder, and the app needs a file there to note which workspace was open last. Move that folder away, then open a workspace.`,
  };
  expect(problems).toEqual([inTheWay]);
  const opened = handlers["workspace.open"]({ workspace: id });
  await expect(opened).rejects.toMatchObject(inTheWay);
  expect(windows).toEqual(new Set(["manage"]));

  await rename(lastFile(), join(data, "moved-away"));
  await handlers["workspace.open"]({ workspace: id });
  const list = { open: id, problems: [] };
  expect(await handlers["workspace.list"]({})).toMatchObject(list);
  expect(await openAfterRestart()).toBe(id);
});

test("a last workspace that is gone opens Manage Workspaces without a word", async () => {
  const { id } = await store.create("Work");
  await store.open(id);
  await rm(workspaceFile(id));
  const { windows, handlers, showFirst } = run();
  await showFirst();
  expect(windows).toEqual(new Set(["manage"]));
  expect(await handlers["workspace.list"]({})).toEqual({
    found: [],
    open: null,
    problems: [],
  });
});

test("a last workspace whose file can't be read opens Manage Workspaces", async () => {
  const { id } = await store.create("Work");
  await store.open(id);
  await storeFile(id, "{");
  const { windows, handlers, showFirst } = run();
  await showFirst();
  expect(windows).toEqual(new Set(["manage"]));
  expect(await handlers["workspace.list"]({})).toMatchObject({
    open: null,
    problems: [{ message: expect.stringContaining(workspaceFile(id)) }],
  });
});

test("a workspace that can't be noted as the last one stays closed", async () => {
  const { handlers, windows, one, two } = await runWithTwo();
  windows.clear();
  vi.mocked(writeFile).mockRejectedValueOnce(systemError("ENOSPC"));
  await expect(
    handlers["workspace.open"]({ workspace: two.id }),
  ).rejects.toMatchObject({
    category: "unavailable",
    message: `The app's data folder ${data} can't be written: Error: ENOSPC: injected. Free some space on its disk, then open a workspace.`,
  });
  expect(windows).toEqual(new Set());
  expect((await handlers["workspace.list"]({})).open).toBe(one.id);
  expect(await openAfterRestart()).toBe(one.id);
  await expect(
    handlers["workspace.open"]({ workspace: UNKNOWN_ID }),
  ).rejects.toMatchObject({ category: "not-found" });
  expect((await handlers["workspace.list"]({})).open).toBe(one.id);
  expect(await openAfterRestart()).toBe(one.id);
});

test("removing a workspace that couldn't be opened leaves the open one", async () => {
  const { handlers, windows, two } = await runWithTwo();
  vi.mocked(writeFile).mockRejectedValueOnce(systemError("ENOSPC"));
  const switched = handlers["workspace.switch"]({ workspace: two.id });
  await expect(switched).rejects.toMatchObject({ category: "unavailable" });
  await handlers["workspace.remove"]({ workspace: two.id });
  expect(windows).toEqual(new Set(["main"]));
});

test("a workspace is renamed in its own file, and keeps the rest", async () => {
  const { id } = await store.create("Work");
  const { id: repository } = await store.add(id, fixture.shared);
  const added = await store.trust(repository, fixture.shared);
  await store.open(id);
  const renamed = { id, name: "Play", repositories: [added] };
  expect(await store.rename(id, "Play")).toEqual(renamed);
  const { handlers, showFirst } = run();
  await showFirst();
  expect(await handlers["workspace.list"]({})).toEqual({
    found: [renamed],
    open: id,
    problems: [],
  });
  expect(await readdir(join(data, "workspaces"))).toEqual([`${id}.json`]);
});

const takenAs = (name: string) => ({
  category: "validation",
  message: `The name "${name}" is taken by another workspace. Type another name.`,
});

describe("a name that is taken", () => {
  test.each([
    ["as it is", "Café Tools"],
    ["in another case", "CAFÉ tools"],
    ["in another Unicode form", "Café Tools".normalize("NFD")],
    ["with spaces around it", " Café Tools\u00a0"],
    ["with more or other spaces in it", "Café \t\u00a0Tools"],
  ])("is refused %s", async (_, name) => {
    const taken = await store.create("Café Tools");
    const other = await store.create("Work");
    const files = await listing(data);
    const refusal = takenAs("Café Tools");
    await expect(store.create(name)).rejects.toMatchObject(refusal);
    await expect(store.rename(other.id, name)).rejects.toMatchObject(refusal);
    expect(await listing(data)).toEqual(files);
    await store.remove(taken.id);
    expect((await store.rename(other.id, name)).name).toBe(name);
  });

  test("is refused to all but the first of two who ask at once", async () => {
    const both = [store.create("Work"), store.create("work")];
    await expect(both[1]).rejects.toMatchObject(takenAs("Work"));
    expect(await onlyWorkspace()).toEqual(await both[0]);
    const { id } = await store.create("Other");
    const renamed = store.rename(id, "Play");
    await expect(store.create("Play")).rejects.toMatchObject(takenAs("Play"));
    await renamed;
  });

  test("is refused in any spelling of it", async () => {
    const spelled = fc.constantFrom<((name: string) => string)[]>(
      (name) => name.toLowerCase(),
      (name) => name.normalize("NFC"),
      (name) => name.normalize("NFD"),
      (name) => ` ${name}\t`,
      (name) => name.replaceAll(" ", "\u00a0 "),
    );
    await assertOnDisk(
      fc.asyncProperty(
        fc.string({ minLength: 1, unit: "binary" }),
        fc.array(spelled, { maxLength: 4 }),
        async (name, spellings) => {
          const { id } = await store.create(name);
          const again = spellings.reduce((held, spell) => spell(held), name);
          await expect(store.create(again)).rejects.toMatchObject(
            takenAs(name),
          );
          await store.remove(id);
        },
      ),
    );
  });
});

describe("a name of the workspace's own", () => {
  test("is changed to another spelling", async () => {
    const { id } = await store.create("Work");
    for (const name of ["WORK", "work", "work"]) {
      expect((await store.rename(id, name)).name).toBe(name);
    }
  });

  test("that another shares already is opened and renamed in either", async () => {
    for (const id of [WORKSPACE_ID, UNKNOWN_ID]) {
      for (const shares of [WORKSPACE_ID, UNKNOWN_ID]) {
        await storeFile(shares, JSON.stringify({ ...validFile, id: shares }));
      }
      await store.open(id);
      expect(store.isOpen(id)).toBe(true);
      const again = store.rename(id, "work");
      await expect(again).rejects.toMatchObject(takenAs("Work"));
      expect((await store.rename(id, "Play")).name).toBe("Play");
    }
  });

  test("is free when only a file that can't be read has it", async () => {
    const { id } = await store.create("Work");
    await storeFile(UNKNOWN_ID, '{ "name": "Play" ');
    expect((await store.rename(id, "Play")).name).toBe("Play");
    await store.create("Work");
    expect((await store.list()).problems).toMatchObject([
      { message: expect.stringContaining(UNKNOWN_ID) },
    ]);
  });
});

test.each(["Work", "W orks", "W örk", "Ｗ ork"])(
  "a name that only looks like a taken one is free: %j",
  async (name) => {
    await store.create("W ork");
    expect((await store.create(name)).name).toBe(name);
  },
);

test("removing a workspace deletes the app's record of it and no file of its folders", async () => {
  const folders = [fixture.svcLive, fixture.shared];
  const before = await Promise.all(folders.map(listing));
  const { id } = await store.create("Work");
  const other = await store.create("Other");
  const added = [];
  for (const folder of folders) added.push((await store.add(id, folder)).id);
  await store.trust(String(added[0]), fixture.svcLive);
  expect(await store.remove(id)).toEqual(added);
  expect(await store.list()).toEqual({
    found: [other],
    open: null,
    problems: [],
  });
  expect(await readdir(join(data, "workspaces"))).toEqual([`${other.id}.json`]);
  expect(await Promise.all(folders.map(listing))).toEqual(before);
  const again = await store.add(other.id, fixture.svcLive);
  expect(again.trusted).toBe(false);
  for (const change of [store.remove(id), store.rename(id, "Work")]) {
    await expect(change).rejects.toMatchObject({
      category: "not-found",
      message: expect.stringContaining(id),
    });
  }
});

test("a new data folder holds no workspaces", async () => {
  expect(await store.list()).toEqual({ found: [], open: null, problems: [] });
});

async function requestsOnAddedFolder() {
  const { id } = await store.create("Work");
  const { id: repository } = await store.add(id, fixture.shared);
  const changes = {
    create: () => store.create("Other"),
    add: () => store.add(id, fixture.base),
    rename: () => store.rename(id, "Renamed"),
    locate: () => store.locate(repository, fixture.tool),
    drop: () => store.drop(repository),
    remove: () => store.remove(id),
  };
  return { list: () => store.list(), ...changes };
}

async function expectAllToFailAlike(
  requests: Record<string, () => Promise<unknown>>,
  failure: object,
) {
  const messages = new Set<string>();
  for (const request of Object.values(requests)) {
    const error = await request().catch((thrown: unknown) => thrown);
    expect(error).toMatchObject(failure);
    messages.add(String(error));
  }
  expect(messages.size).toBe(1);
}

const folderAdvice =
  "Make it a folder you can read and write to, then try again.";
const spaceAdvice = "Free some space on its disk, then try again.";

function folderFailure(access: "read" | "written", why: string, fix: string) {
  const path = join(data, "workspaces");
  const start = `The workspaces folder ${path} can't be ${access}: Error: ${why}`;
  return {
    category: "unavailable",
    message: expect.toSatisfy(
      (message: string) => message.startsWith(start) && message.endsWith(fix),
      `${start} … ${fix}`,
    ),
  };
}

test.each([
  ["can't be listed", 0o300],
  ["can't be entered", 0o600],
])("a workspaces folder that %s fails every request alike", async (_, mode) => {
  const requests = await requestsOnAddedFolder();
  await chmod(join(data, "workspaces"), mode);
  await expectAllToFailAlike(
    requests,
    folderFailure("read", "EACCES", folderAdvice),
  );
  await chmod(join(data, "workspaces"), 0o700);
  for (const request of Object.values(requests)) await request();
});

test("a file in the workspaces folder's place fails every request alike", async () => {
  const requests = await requestsOnAddedFolder();
  const folder = join(data, "workspaces");
  await rename(folder, join(data, "kept"));
  await writeFile(folder, "");
  await expectAllToFailAlike(
    requests,
    folderFailure("read", "ENOTDIR", folderAdvice),
  );
  await rm(folder);
  await rename(join(data, "kept"), folder);
  for (const request of Object.values(requests)) await request();
});

test("a read-only workspaces folder is listed, and refuses each change", async () => {
  const { list, ...changes } = await requestsOnAddedFolder();
  const before = await list();
  await chmod(join(data, "workspaces"), 0o500);
  for (const change of Object.values(changes)) {
    await expect(change()).rejects.toMatchObject(
      folderFailure("written", "EACCES", folderAdvice),
    );
  }
  expect(await list()).toEqual(before);
  await chmod(join(data, "workspaces"), 0o700);
  for (const change of Object.values(changes)) await change();
});

function systemError(code: string): Error {
  return Object.assign(new Error(`${code}: injected`), { code });
}

test.each([
  ["ENOSPC", spaceAdvice],
  ["EDQUOT", spaceAdvice],
  ["EACCES", folderAdvice],
  ["EPERM", folderAdvice],
  ["EROFS", folderAdvice],
  ["EEXIST", folderAdvice],
  ["ENOTDIR", folderAdvice],
])(
  "each change that fails to write with %s says how to fix it",
  async (code, advice) => {
    const { list, ...changes } = await requestsOnAddedFolder();
    const before = await list();
    for (const [name, change] of Object.entries(changes)) {
      const step = name === "remove" ? rm : writeFile;
      vi.mocked(step).mockRejectedValueOnce(systemError(code));
      await expect(change()).rejects.toMatchObject(
        folderFailure("written", code, advice),
      );
    }
    expect(await list()).toEqual(before);
    for (const change of Object.values(changes)) await change();
  },
);

test.each([
  ["another code", systemError("EIO")],
  ["no code", new Error("broken")],
])("an error with %s is passed on as it is", async (_, unknown) => {
  vi.mocked(readdir).mockRejectedValueOnce(unknown);
  await expect(store.list()).rejects.toBe(unknown);
  vi.mocked(writeFile).mockRejectedValueOnce(unknown);
  await expect(store.create("Work")).rejects.toBe(unknown);
});

test("workspaces are listed by name, then by id", async () => {
  await storeFile(UNKNOWN_ID, JSON.stringify({ ...validFile, id: UNKNOWN_ID }));
  await storeFile(WORKSPACE_ID, JSON.stringify(validFile));
  const early = await store.create("Early");
  const { found } = await store.list();
  expect(found.map(({ id }) => id)).toEqual([
    early.id,
    WORKSPACE_ID,
    UNKNOWN_ID,
  ]);
});

test("a repository's languages come from the files in its root", async () => {
  const both = join(fixture.root, "both");
  const plain = join(fixture.root, "plain");
  await mkdir(both);
  await writeFile(join(both, "pyproject.toml"), "");
  await writeFile(join(both, "Cargo.toml"), "");
  await mkdir(join(plain, "Cargo.toml"), { recursive: true });
  const { id } = await store.create("Work");
  const languages = async (folder: string) =>
    (await store.add(id, folder)).languages;
  expect(await languages(fixture.shared)).toEqual(["python"]);
  expect(await languages(fixture.base)).toEqual(["rust"]);
  expect(await languages(both)).toEqual(["python", "rust"]);
  expect(await languages(plain)).toEqual([]);
});

test("a new repository isn't trusted", async () => {
  const { id } = await store.create("Work");
  expect((await store.add(id, fixture.tool)).trusted).toBe(false);
});

const notUtf8 = Buffer.from(JSON.stringify(validFile));
notUtf8[notUtf8.indexOf(validFile.name)] = 0xff;

const unreadable: [string, string | Uint8Array][] = [
  ["isn't JSON", "{"],
  ["isn't UTF-8", notUtf8],
  ["has format 2", JSON.stringify({ ...validFile, format: 2 })],
  ["misses a field", JSON.stringify({ ...validFile, name: undefined })],
  ["has an unknown field", JSON.stringify({ ...validFile, color: "red" })],
  [
    "has an unknown field in a folder",
    JSON.stringify({
      ...validFile,
      folders: [{ ...validFile.folders[0], color: "red" }],
    }),
  ],
  ["holds another id", JSON.stringify({ ...validFile, id: UNKNOWN_ID })],
  [
    "holds a relative path",
    JSON.stringify({
      ...validFile,
      folders: [{ id: FOLDER_ID, path: "shared", trusted: false }],
    }),
  ],
  [
    "holds a path with a zero character",
    JSON.stringify({
      ...validFile,
      folders: [{ id: FOLDER_ID, path: "/\0", trusted: false }],
    }),
  ],
];

test.each(unreadable)(
  "a workspace file that %s is reported and kept",
  async (_, content) => {
    await storeFile(WORKSPACE_ID, content);
    const path = workspaceFile(WORKSPACE_ID);
    const problem = {
      category: "validation",
      message: expect.stringContaining(path),
    };
    expect(await store.list()).toEqual({
      found: [],
      open: null,
      problems: [problem],
    });
    await expect(store.add(WORKSPACE_ID, fixture.shared)).rejects.toMatchObject(
      problem,
    );

    const other = await store.create("Other");
    await store.add(other.id, fixture.shared);
    expect(await readFile(path)).toEqual(Buffer.from(content));
    const { found, problems } = await store.list();
    expect(found.map(({ name }) => name)).toEqual(["Other"]);
    expect(problems).toEqual([problem]);
  },
);

test("a workspace file that can't be opened is reported", async () => {
  await mkdir(workspaceFile(WORKSPACE_ID), { recursive: true });
  const other = await store.create("Other");
  const { found, problems } = await store.list();
  expect(found).toEqual([other]);
  expect(problems).toEqual([
    {
      category: "unavailable",
      message: expect.stringContaining(workspaceFile(WORKSPACE_ID)),
    },
  ]);
});

test.each([
  ["write", writeFile],
  ["rename", rename],
])("a failed %s leaves the old file and nothing else", async (_, step) => {
  const { id } = await store.create("Work");
  const old = await readFile(workspaceFile(id));
  vi.mocked(step).mockRejectedValueOnce(systemError("ENOSPC"));
  await expect(store.add(id, fixture.shared)).rejects.toMatchObject(
    folderFailure("written", "ENOSPC", spaceAdvice),
  );
  expect(await readFile(workspaceFile(id))).toEqual(old);
  expect(await readdir(join(data, "workspaces"))).toEqual([`${id}.json`]);
  await store.add(id, fixture.shared);
  expect((await onlyWorkspace())?.repositories).toHaveLength(1);
});

test("what a crash left half-written is ignored", async () => {
  const { id } = await store.create("Work");
  await writeFile(`${workspaceFile(id)}.${UNKNOWN_ID}.tmp`, '{ "format": 1,');
  expect((await onlyWorkspace())?.id).toBe(id);
});

test("a folder reached through a symbolic link is stored canonical", async () => {
  const alias = join(fixture.root, "alias");
  await symlink(fixture.shared, alias);
  const { id } = await store.create("Work");
  expect((await store.add(id, alias)).path).toBe(fixture.shared);
  const stored = await readFile(workspaceFile(id), "utf8");
  expect(JSON.parse(stored).folders[0].path).toBe(fixture.shared);
});

test("a folder replaced by a symbolic link is missing until located", async () => {
  const { id } = await store.create("Work");
  const { id: repository } = await store.add(id, fixture.shared);
  const moved = join(fixture.root, "moved");
  await rename(fixture.shared, moved);
  await symlink(moved, fixture.shared);
  expect((await onlyWorkspace())?.repositories[0]).toMatchObject({
    languages: [],
    state: "missing",
  });
  const located = await store.locate(repository, fixture.shared);
  expect(located).toMatchObject({ path: moved, state: "present" });
});

test("a folder replaced by a file is missing", async () => {
  const { id } = await store.create("Work");
  await store.add(id, fixture.shared);
  await rename(fixture.shared, join(fixture.root, "moved"));
  await writeFile(fixture.shared, "");
  expect((await onlyWorkspace())?.repositories[0]?.state).toBe("missing");
});

/** Takes away every right to a folder until the test is over. */
async function lock(folder: string): Promise<void> {
  await chmod(folder, 0);
  onTestFinished(() => chmod(folder, 0o700));
}

test.each([
  ["it", () => fixture.shared],
  ["one around it", () => join(fixture.root, "around")],
])(
  "a folder that can't be read (%s is locked) says so and keeps its trust",
  async (_, locked) => {
    await mkdir(join(fixture.root, "around"));
    const isOwn = locked() === fixture.shared;
    const folder = isOwn ? fixture.shared : join(locked(), "shared");
    if (!isOwn) await rename(fixture.shared, folder);
    const { id } = await store.create("Work");
    const added = await store.add(id, folder);
    const trusted = await store.trust(added.id, folder);
    await lock(locked());

    const problem = {
      category: "unavailable",
      message: expect.stringMatching(
        /^The folder (.*) can't be read: Error: EACCES: .*\. Make it and every folder around it one you can open, then try again\.$/,
      ),
    };
    const { found, problems } = await store.list();
    expect(problems).toEqual([problem]);
    expect(problems[0]?.message).toContain(`The folder ${folder} can't`);
    expect(found[0]?.repositories).toEqual([{ ...trusted, languages: [] }]);
    await expect(
      store.withRepository(added.id, () => {}),
    ).rejects.toMatchObject(problem);
    if (!isOwn) {
      const picked = store.add(id, folder);
      await expect(picked).rejects.toMatchObject(problem);
    }

    await chmod(locked(), 0o700);
    expect((await onlyWorkspace())?.repositories).toEqual([trusted]);
  },
);

test("a folder that can't be found is put back, located or removed", async () => {
  const { id } = await store.create("Work");
  const { id: repository } = await store.add(id, fixture.shared);
  await rename(fixture.shared, join(fixture.root, "moved"));
  await expect(
    store.withRepository(repository, () => {}),
  ).rejects.toMatchObject({
    category: "not-found",
    message: `The folder ${fixture.shared} can't be found. Put it back if it was moved, or, in Manage Workspaces, locate it or remove it from the workspace.`,
  });
});

test("links that lead round in a circle hold no folder and no language", async () => {
  const { id } = await store.create("Work");
  await store.add(id, fixture.shared);
  const manifest = join(fixture.shared, "Cargo.toml");
  await symlink(manifest, manifest);
  expect((await onlyWorkspace())?.repositories[0]).toMatchObject({
    languages: ["python"],
    state: "present",
  });
  await rename(fixture.shared, join(fixture.root, "moved"));
  await symlink(fixture.shared, fixture.shared);
  expect((await onlyWorkspace())?.repositories[0]?.state).toBe("missing");
});

test("the same folder added twice is refused", async () => {
  const { id } = await store.create("Work");
  await store.add(id, fixture.shared);
  const alias = join(fixture.root, "alias");
  await symlink(fixture.shared, alias);
  for (const folder of [fixture.shared, alias]) {
    await expect(store.add(id, folder)).rejects.toMatchObject({
      category: "validation",
      message: `${fixture.shared} was already added to this workspace. Pick another folder.`,
    });
  }
  expect((await onlyWorkspace())?.repositories).toHaveLength(1);
});

test("two workspaces can hold the same folder", async () => {
  const one = await store.create("One");
  const two = await store.create("Two");
  const first = await store.add(one.id, fixture.shared);
  const second = await store.add(two.id, fixture.shared);
  expect(second.id).not.toBe(first.id);
  await store.drop(second.id);
  const { found } = await store.list();
  expect(found.map(({ repositories }) => repositories)).toEqual([[first], []]);
});

test("a repository can't be located at another one's folder", async () => {
  const { id } = await store.create("Work");
  const shared = await store.add(id, fixture.shared);
  await store.add(id, fixture.base);
  await expect(store.locate(shared.id, fixture.base)).rejects.toMatchObject({
    category: "validation",
  });
  expect(await store.locate(shared.id, fixture.shared)).toEqual(shared);
});

test("a path that isn't a folder is refused", async () => {
  const { id } = await store.create("Work");
  const file = join(fixture.shared, "pyproject.toml");
  await expect(store.add(id, file)).rejects.toMatchObject({
    category: "validation",
    message: expect.stringContaining(file),
  });
  const gone = join(fixture.root, "gone");
  await expect(store.add(id, gone)).rejects.toMatchObject({
    category: "not-found",
    message: expect.stringContaining(gone),
  });
});

test("an unknown workspace or repository is not found", async () => {
  const { id } = await store.create("Work");
  await store.add(id, fixture.shared);
  const notFound = {
    category: "not-found",
    message: expect.stringContaining(UNKNOWN_ID),
  };
  await expect(store.add(UNKNOWN_ID, fixture.shared)).rejects.toMatchObject(
    notFound,
  );
  const removed = {
    category: "not-found",
    message: `No workspace that can be read has a repository with the ID ${UNKNOWN_ID}. It may have been removed from its workspace; its files stay where they are. Reload the workspace.`,
  };
  await expect(store.drop(UNKNOWN_ID)).rejects.toMatchObject(removed);
  await expect(store.locate(UNKNOWN_ID, fixture.shared)).rejects.toMatchObject(
    removed,
  );
});

test("a repository in a file that can't be read names the file", async () => {
  const { id } = await store.create("Work");
  const { id: repository } = await store.add(id, fixture.shared);
  await store.create("Other");
  await writeFile(workspaceFile(id), "{");
  const unread = {
    category: "not-found",
    message: expect.stringContaining(workspaceFile(id)),
  };
  await expect(store.drop(repository)).rejects.toMatchObject(unread);
  await expect(store.locate(repository, fixture.shared)).rejects.toMatchObject(
    unread,
  );
});

test("removing a folder keeps the other folders in order", async () => {
  const { id } = await store.create("Work");
  const live = await store.add(id, fixture.svcLive);
  const shared = await store.add(id, fixture.shared);
  const tool = await store.add(id, fixture.tool);
  await store.drop(shared.id);
  expect((await onlyWorkspace())?.repositories).toEqual([live, tool]);
});

test("changes made at the same time are all kept", async () => {
  const { id } = await store.create("Work");
  const refused = store.add(id, join(fixture.root, "gone"));
  const added = [fixture.svcLive, fixture.shared, fixture.tool].map((folder) =>
    store.add(id, folder),
  );
  await expect(refused).rejects.toMatchObject({ category: "not-found" });
  const repositories = await Promise.all(added);
  const kept = (await onlyWorkspace())?.repositories;
  expect(kept).toHaveLength(repositories.length);
  expect(kept).toEqual(expect.arrayContaining(repositories));
});

test("any workspace written is read back equal", async () => {
  const folders = ["svcLive", "shared", "svcCopy", "base", "tool"] as const;
  await assertOnDisk(
    fc.asyncProperty(
      fc.string({ minLength: 1, unit: "binary" }),
      fc.shuffledSubarray([...folders]),
      async (name, order) => {
        const { id } = await store.create(name);
        const repositories = [];
        for (const folder of order) {
          repositories.push(await store.add(id, fixture[folder]));
        }
        const { found, problems } = await new WorkspaceStore(data).list();
        expect(problems).toEqual([]);
        expect(found.find((each) => each.id === id)).toEqual({
          id,
          name,
          repositories,
        });
        expect(repositories.map(({ path }) => path)).toEqual(
          order.map((folder) => fixture[folder]),
        );
        await store.remove(id);
      },
    ),
    { numRuns: 25 },
  );
});

test("any JSON gives a workspace or a validation error", async () => {
  const withPath = (path: string) => ({
    format: 1,
    id: WORKSPACE_ID,
    name: "",
    folders: [{ id: FOLDER_ID, path, trusted: false }],
  });
  const nearlyValid = fc.record({
    format: fc.oneof(fc.constant(1), fc.jsonValue()),
    id: fc.oneof(fc.constant(WORKSPACE_ID), fc.jsonValue()),
    name: fc.oneof(fc.string(), fc.jsonValue()),
    folders: fc.oneof(
      fc.jsonValue(),
      fc.array(
        fc.record({
          id: fc.oneof(fc.uuid(), fc.jsonValue()),
          path: fc.oneof(
            fc.string({ unit: "binary" }).map((path) => `/${path}`),
            fc.jsonValue(),
          ),
          trusted: fc.oneof(fc.boolean(), fc.jsonValue()),
        }),
        { maxLength: 2 },
      ),
    ),
  });
  await assertOnDisk(
    fc.asyncProperty(fc.oneof(fc.jsonValue(), nearlyValid), async (value) => {
      await storeFile(WORKSPACE_ID, JSON.stringify(value));
      const { found, problems } = await store.list();
      expect(found.length + problems.length).toBe(1);
      for (const { category, message } of problems) {
        expect(category).toBe("validation");
        expect(message).toContain(basename(workspaceFile(WORKSPACE_ID)));
      }
    }),
    { numRuns: 300, examples: [[withPath("/\0")]] },
  );
});

test("only the user's yes trusts a repository, and it lasts", async () => {
  const { id } = await store.create("Work");
  const added = await store.add(id, fixture.tool);
  const other = await store.add(id, fixture.base);
  expect([added.trusted, other.trusted]).toEqual([false, false]);
  const trusted = { ...added, trusted: true };
  expect(await store.trust(added.id, added.path)).toEqual(trusted);
  expect(await onlyWorkspace(new WorkspaceStore(data))).toMatchObject({
    repositories: [trusted, other],
  });
  await expect(store.trust(UNKNOWN_ID, fixture.tool)).rejects.toMatchObject({
    category: "not-found",
  });
});

test("trust ends with the folder it was given to", async () => {
  const { id } = await store.create("Work");
  const { id: tool } = await store.add(id, fixture.tool);
  await store.trust(tool, fixture.tool);
  const located = await store.locate(tool, fixture.base);
  expect(located).toMatchObject({ path: fixture.base, trusted: false });
  expect(await store.locate(tool, fixture.tool)).toMatchObject({
    trusted: false,
  });
  await store.trust(tool, fixture.tool);
  await store.drop(tool);
  expect(await store.add(id, fixture.tool)).toMatchObject({ trusted: false });
});
