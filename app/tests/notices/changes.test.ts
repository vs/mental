import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { dispatch } from "../../desktop/dispatch.ts";
import { readSource } from "../../desktop/files/read.ts";
import { desktopHandlers } from "../../desktop/handlers.ts";
import { WorkspaceStore } from "../../desktop/workspaces.ts";
import { REAL_SYSTEM_MS, SYSTEM_WAIT } from "../support/limits.ts";
import { standInWindows } from "../support/stand-in-windows.ts";
import { untilTold } from "../support/until-told.ts";
import {
  makeWork,
  type Opened,
  systemError,
  type Work,
  watched,
} from "../support/work-folder.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

vi.mock("node:fs", { spy: true });

let work: Work;

beforeEach(async () => {
  work = await makeWork();
});

const hears =
  (sent: Opened["sent"], repository: string, path: string) =>
  (limit: { timeout: number }) =>
    vi.waitFor(
      () =>
        expect(sent).toContainEqual({
          event: "files.changed",
          payload: { repository, paths: expect.arrayContaining([path]) },
        }),
      limit,
    );

async function sized(name: string, bytes: number): Promise<string> {
  const path = join(work.folder, name);
  await writeFile(path, Buffer.alloc(bytes, "a line of text\n"));
  return path;
}

test("F13 follows and limits files", async () => {
  for (const [bytes, highlight] of [
    [1_999_999, true],
    [2_000_000, true],
    [2_000_001, false],
    [20_000_000, false],
  ] as const) {
    const content = await readSource(await sized("sized", bytes));
    if (content.kind !== "text") throw new Error(content.kind);
    expect(content.highlight).toBe(highlight);
    expect(content.text.length).toBe(bytes);
  }
  expect(await readSource(await sized("sized", 20_000_001))).toEqual({
    kind: "too-large",
    bytes: 20_000_001,
  });
  for (const bytes of [
    [0x61, 0, 0x62],
    [0x61, 0xff, 0x62],
  ]) {
    await writeFile(join(work.folder, "bytes"), Buffer.from(bytes));
    expect(await readSource(join(work.folder, "bytes"))).toEqual({
      kind: "not-text",
    });
  }
  for (const gone of ["gone", "bytes/below-a-file"]) {
    expect(await readSource(join(work.folder, gone))).toEqual({
      kind: "deleted",
    });
  }

  await writeFile(join(work.folder, "open.py"), "one\n");
  const { ask, repository, sent } = await work.opened(work.folder);
  expect(await ask("files.list", { repository })).toEqual({
    ok: true,
    value: ["bytes", "open.py", "sized"],
  });
  const read = { repository, path: "open.py" };
  expect(await ask("files.read", read)).toEqual({
    ok: true,
    value: { kind: "text", text: "one\n", highlight: true },
  });
  sent.length = 0;
  await untilTold(
    () => writeFile(join(work.folder, "open.py"), "one\ntwo\n"),
    hears(sent, repository, "open.py"),
  );
  expect(await ask("files.read", read)).toEqual({
    ok: true,
    value: { kind: "text", text: "one\ntwo\n", highlight: true },
  });
});

test("new, replaced and deleted files are reported by their paths", async () => {
  const toDelete = Array.from({ length: 20 }, (_, number) => `gone-${number}`);
  await work.put("a.py", ...toDelete);
  const { calls, ended } = watched(work.folder);
  const seen = (path: string) => (limit: { timeout: number }) =>
    vi.waitFor(() => expect(calls.flat()).toContainEqual(path), limit);
  await untilTold(() => work.put("new/deep/b.py"), seen("new/deep/b.py"));

  await untilTold(async () => {
    await work.put("a.tmp");
    await rename(join(work.folder, "a.tmp"), join(work.folder, "a.py"));
  }, seen("a.py"));

  calls.length = 0;
  await untilTold(
    () => rm(join(work.folder, toDelete.pop() ?? "")),
    seen(expect.stringMatching(/^gone-/)),
  );
  expect(ended).not.toHaveBeenCalled();
});

test("a linked repository stays allowed after a restart, and none after its unlink", async () => {
  await work.put("a.py");
  const { ask, repository, sent, stop, store } = await work.opened(work.folder);
  stop();
  const restarted = desktopHandlers(
    new WorkspaceStore(join(work.fixture.root, "data")),
    standInWindows({
      send: (event, payload) => sent.push({ event, payload }),
    }),
  );
  onTestFinished(restarted.stop);
  const asked = ["files.list", { repository }] as const;
  const read = ["files.read", { repository, path: "a.py" }] as const;
  for (const [name, params] of [asked, read]) {
    expect(await dispatch(restarted.handlers, name, params)).toMatchObject({
      ok: true,
    });
  }
  await untilTold(() => work.put("b.py"), hears(sent, repository, "b.py"));

  await dispatch(restarted.handlers, "workspace.unlink", { repository });
  expect((await store.list()).found[0]?.repositories).toEqual([]);
  for (const [name, params] of [asked, read]) {
    expect(await ask(name, params)).toMatchObject({
      ok: false,
      error: { category: "not-found" },
    });
  }
  sent.length = 0;
  await work.put("c.py");
  await pause(300);
  expect(sent).toEqual([]);
});

test("a repository that is located is followed in its new folder", async () => {
  await work.put("a.py");
  const { ask, repository, sent, pick } = await work.opened(work.folder);
  await ask("files.list", { repository });
  const moved = `${work.folder}-moved`;
  await rename(work.folder, moved);
  expect(await ask("files.list", { repository })).toMatchObject({
    ok: false,
    error: {
      category: "not-found",
      message: expect.stringMatching(/work.*Locate.*Manage Workspaces/s),
    },
  });
  pick(moved);
  await ask("workspace.locate", { repository });
  expect(await ask("files.list", { repository })).toEqual({
    ok: true,
    value: ["a.py"],
  });
  await untilTold(
    () => writeFile(join(moved, "b.py"), ""),
    hears(sent, repository, "b.py"),
  );
});

test("a locate that is canceled leaves the repository followed", async () => {
  const { ask, repository, sent, pick } = await work.opened(work.folder);
  await ask("files.list", { repository });
  pick(null);
  await ask("workspace.locate", { repository });
  await untilTold(() => work.put("b.py"), hears(sent, repository, "b.py"));
});

test("the page hears why a repository is no longer followed, and can ask again", async () => {
  const { ask, repository, sent } = await work.opened(work.folder);
  const source = Promise.withResolvers<fs.FSWatcher>();
  const real = fs.watch;
  vi.mocked(fs.watch).mockImplementationOnce(((
    ...args: Parameters<typeof real>
  ) => {
    const watcher = real(...args);
    source.resolve(watcher);
    return watcher;
  }) as never);
  await ask("files.list", { repository });
  (await source.promise).emit("error", systemError("EMFILE"));
  expect(sent).toContainEqual({
    event: "files.unwatched",
    payload: {
      repository,
      error: {
        category: "unavailable",
        message: expect.stringContaining("EMFILE"),
      },
    },
  });
  await ask("files.list", { repository });
  await untilTold(() => work.put("b.py"), hears(sent, repository, "b.py"));
});

test("a new file is found once its folder's change is told", async () => {
  const { ask, workspace, repository, sent } = await work.opened(work.folder);
  await ask("files.list", { repository });
  const named = async () => {
    const search = randomUUID();
    const asked = { search, workspace, what: "files", query: "brand.py" };
    await ask("names.search", asked);
    const last = expect.objectContaining({ search, waiting: [] });
    await vi.waitFor(
      () => expect(sent.at(-1)?.payload).toEqual(last),
      SYSTEM_WAIT,
    );
    return sent.at(-1)?.payload;
  };
  expect(await named()).toMatchObject({ results: [] });
  await untilTold(
    () => work.put("brand.py"),
    (limit) =>
      vi.waitFor(
        async () =>
          expect(await named()).toMatchObject({
            results: [{ place: { repository, path: "brand.py" } }],
          }),
        limit,
      ),
  );
});
