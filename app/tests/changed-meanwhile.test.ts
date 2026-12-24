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
import { desktopHandlers } from "../desktop/handlers.ts";
import { WorkspaceStore } from "../desktop/workspaces.ts";
import type { Workspace } from "../host/contract.ts";
import { type Fixture, makeFixture } from "./support/fixture.ts";
import { standInWindows } from "./support/stand-in-windows.ts";

vi.mock("node:fs/promises", { spy: true });

const disk = await vi.importActual<typeof fs>("node:fs/promises");
const silent = new Map<unknown, () => Promise<string>>();

let fixture: Fixture;

beforeEach(async () => {
  silent.clear();
  vi.mocked(fs.realpath).mockImplementation(
    ((path: string) =>
      silent.get(path)?.() ?? disk.realpath(path)) as typeof fs.realpath,
  );
  fixture = await makeFixture();
});

afterEach(() => fixture.remove());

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

async function opened() {
  const store = new WorkspaceStore(join(fixture.root, "data"));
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
  await expect.poll(volume.asked).toBe(1);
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
