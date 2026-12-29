import * as fs from "node:fs/promises";
import { join } from "node:path";
import {
  afterEach,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { dispatch } from "../desktop/dispatch.ts";
import { desktopHandlers, type Windows } from "../desktop/handlers.ts";
import { WorkspaceStore } from "../desktop/workspaces.ts";
import type { Reply, Repository, Workspace } from "../host/contract.ts";
import { type Fixture, makeFixture } from "./support/fixture.ts";
import { REAL_SYSTEM_MS, SYSTEM_WAIT } from "./support/limits.ts";
import { standInWindows } from "./support/stand-in-windows.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

vi.mock("node:fs/promises", { spy: true });

const LIMIT_MS = 250;
const disk = await vi.importActual<typeof fs>("node:fs/promises");

let fixture: Fixture;
let data: string;

beforeEach(async () => {
  fixture = await makeFixture();
  data = join(fixture.root, "data");
});

afterEach(() => fixture.remove());

/** Keeps the app from reading its own folder until the disk answers. */
function silenceDisk(): () => void {
  const answered = Promise.withResolvers<void>();
  const readdir = disk.readdir as (...asked: unknown[]) => Promise<never>;
  vi.mocked(fs.readdir).mockImplementation(async (path, options) => {
    if (path === join(data, "workspaces")) await answered.promise;
    return readdir(path, options);
  });
  onTestFinished(() => void vi.mocked(fs.readdir).mockReset());
  return answered.resolve;
}

/** The app with an open workspace of one folder, and another workspace. */
async function opened(given: Partial<Windows> = {}) {
  const store = new WorkspaceStore(data);
  const one = await store.create("One");
  const two = await store.create("Two");
  const shared = await store.add(one.id, fixture.shared);
  await store.open(one.id);
  const windows = {
    pickFolder: vi.fn(async () => fixture.base),
    send: vi.fn(),
    show: vi.fn(async () => {}),
    isOpen: () => true,
    close: vi.fn(),
    ...given,
  };
  const { handlers, stop } = desktopHandlers(store, standInWindows(windows), {
    limitMs: LIMIT_MS,
  });
  onTestFinished(stop);
  const ask = (name: string, params: object) =>
    dispatch(handlers, name, params);
  const list = async () => {
    const reply = await ask("workspace.list", {});
    return (
      reply as Extract<
        Reply<{ found: Workspace[]; open: string }>,
        { ok: true }
      >
    ).value;
  };
  return { ask, list, windows, one, two, shared };
}

type Opened = Awaited<ReturnType<typeof opened>>;

const mend =
  "Connect a network volume or a disk that doesn't answer again, or eject it, then try again.";
const unconfirmed = {
  ok: false,
  error: {
    category: "unavailable",
    message: `The change took longer than 0.25 s. It can still be made once the disk answers, and is shown then. ${mend}`,
  },
};

test("a list or an image that takes too long is given up", async () => {
  const { ask, list, one, shared } = await opened();
  const answer = silenceDisk();
  const tooSlow = {
    ok: false,
    error: {
      category: "unavailable",
      message:
        "Reading the disk took longer than 0.25 s. A network volume or a disk may not answer: connect it again or eject it, then try again.",
    },
  };
  expect(await ask("workspace.list", {})).toEqual(tooSlow);
  expect(await ask("links.list", { workspace: one.id })).toEqual(tooSlow);
  const image = { repository: shared.id, path: "logo.svg" };
  expect(await ask("files.image", image)).toEqual(tooSlow);
  answer();
  expect((await list()).found).toHaveLength(2);
});

test("a browser that doesn't answer is given up", async () => {
  const { ask } = await opened({ openInBrowser: () => new Promise(() => {}) });
  expect(await ask("web.open", { address: "https://a.example/" })).toEqual({
    ok: false,
    error: {
      category: "unavailable",
      message:
        "The system didn't answer within 0.25 s whether your browser opened. Look at the browser, then click the link again.",
    },
  });
});

const names = ({ found }: { found: Workspace[] }) =>
  found.map(({ name }) => name);
const folders = ({ found }: { found: Workspace[] }): Repository[] =>
  found.flatMap(({ repositories }) => repositories);

test.each<
  [
    string,
    (app: Opened) => object,
    (listed: Awaited<ReturnType<Opened["list"]>>, app: Opened) => void,
  ]
>([
  [
    "workspace.create",
    () => ({ name: "Three" }),
    (listed) => expect(names(listed)).toEqual(["One", "Three", "Two"]),
  ],
  [
    "workspace.rename",
    ({ one }) => ({ workspace: one.id, name: "First" }),
    (listed) => expect(names(listed)).toEqual(["First", "Two"]),
  ],
  [
    "workspace.remove",
    ({ two }) => ({ workspace: two.id }),
    (listed) => expect(names(listed)).toEqual(["One"]),
  ],
  [
    "workspace.open",
    ({ two }) => ({ workspace: two.id }),
    (listed, { two }) => expect(listed.open).toBe(two.id),
  ],
  [
    "workspace.switch",
    ({ two }) => ({ workspace: two.id }),
    (listed, { two }) => expect(listed.open).toBe(two.id),
  ],
  [
    "workspace.add",
    ({ two }) => ({ workspace: two.id }),
    (listed) => expect(folders(listed)).toHaveLength(2),
  ],
  [
    "workspace.drop",
    ({ shared }) => ({ repository: shared.id }),
    (listed) => expect(folders(listed)).toEqual([]),
  ],
  [
    "workspace.locate",
    ({ shared }) => ({ repository: shared.id }),
    (listed) => expect(folders(listed)[0]?.path).toBe(fixture.base),
  ],
  [
    "workspace.trust",
    ({ shared }) => ({ repository: shared.id, path: shared.path }),
    (listed) => expect(folders(listed)[0]?.trusted).toBe(true),
  ],
])(
  "%s that takes too long is given up, and is told once it is made",
  async (request, params, expectMade) => {
    const app = await opened();
    const { windows, ask, list } = app;
    const answer = silenceDisk();
    expect(await ask(request, params(app))).toEqual(unconfirmed);
    expect(windows.send).not.toHaveBeenCalled();
    answer();
    await vi.waitFor(
      () =>
        expect(windows.send).toHaveBeenCalledExactlyOnceWith(
          "workspace.changed",
          expect.anything(),
        ),
      SYSTEM_WAIT,
    );
    expectMade(await list(), app);
    expect(windows.show).not.toHaveBeenCalled();
    expect(windows.close).not.toHaveBeenCalled();
  },
);

test("the open workspace removed late still gives way to Manage Workspaces", async () => {
  const { windows, ask, one } = await opened();
  const answer = silenceDisk();
  const removed = await ask("workspace.remove", { workspace: one.id });
  expect(removed).toEqual(unconfirmed);
  answer();
  await vi.waitFor(
    () => expect(windows.close).toHaveBeenCalledExactlyOnceWith("main"),
    SYSTEM_WAIT,
  );
  expect(windows.show).toHaveBeenCalledExactlyOnceWith("manage");
});

test.each(["workspace.add", "workspace.locate"])(
  "the time the user takes to pick a folder for %s doesn't count",
  async (request) => {
    const picked = Promise.withResolvers<string>();
    const { ask, two, shared } = await opened({
      pickFolder: vi.fn(() => picked.promise),
    });
    const params = request.endsWith("add")
      ? { workspace: two.id }
      : { repository: shared.id };
    const asked = ask(request, params);
    setTimeout(() => picked.resolve(fixture.base), LIMIT_MS * 2);
    expect(await asked).toMatchObject({
      ok: true,
      value: { path: fixture.base },
    });
  },
);

test("a window that doesn't open in time is given up", async () => {
  const { ask, two, windows } = await opened({
    show: vi.fn(() => new Promise<void>(() => {})),
  });
  expect(await ask("workspace.manage", {})).toEqual({
    ok: false,
    error: {
      category: "unavailable",
      message:
        "Opening Manage Workspaces took longer than 0.25 s. Try again; if it happens again, restart the app.",
    },
  });
  expect(await ask("workspace.open", { workspace: two.id })).toEqual(
    unconfirmed,
  );
  expect(windows.close).not.toHaveBeenCalled();
});

test("a window that opens late closes no other", async () => {
  const shown = Promise.withResolvers<void>();
  const { ask, list, two, windows } = await opened({
    show: vi.fn(() => shown.promise),
  });
  expect(await ask("workspace.open", { workspace: two.id })).toEqual(
    unconfirmed,
  );
  expect(windows.show).toHaveBeenCalledExactlyOnceWith("main");
  shown.resolve();
  expect((await list()).open).toBe(two.id);
  expect(windows.close).not.toHaveBeenCalled();
});
