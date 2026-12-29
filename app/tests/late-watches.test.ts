import { fork } from "node:child_process";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { Failure } from "../desktop/failure.ts";
import { Following, follow } from "../desktop/files/follow.ts";
import type { Links } from "../host/contract.ts";
import { REAL_SYSTEM_MS, SYSTEM_WAIT } from "./support/limits.ts";
import { quietWatch } from "./support/told-changes.ts";
import { programWatchingWith } from "./support/watch-programs.ts";
import { makeWork, type Opened, type Work } from "./support/work-folder.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

vi.mock("node:child_process", { spy: true });
vi.mock("../desktop/files/follow.ts", { spy: true });

let work: Work;
let app: Opened;

beforeEach(async () => {
  work = await makeWork();
  await work.put("a.py");
  app = await work.opened(work.folder);
  vi.mocked(follow).mockReset();
});

const NO_MORE = { category: "unavailable", message: "No more." } as const;

/** Has the next watches start when the test says so. */
function startsLater(count = 1) {
  const starts = Array.from({ length: count }, () =>
    Promise.withResolvers<void>(),
  );
  for (const { promise } of starts) {
    const watch = { ...quietWatch(), started: promise, stop: vi.fn() };
    vi.mocked(follow).mockReturnValueOnce(watch);
  }
  return starts;
}

/** Asks, and stops the clock of the app once it waits for its watches. */
async function askWaiting(name: string, params: object, watches = 1) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  onTestFinished(() => void vi.useRealTimers());
  const settled = vi.fn();
  const answer = app.ask(name, params);
  void answer.then(settled);
  while (vi.mocked(follow).mock.calls.length < watches) await nextTurn();
  return { answer, settled };
}

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

const toldOf = (event: string) =>
  app.sent.filter((each) => each.event === event);

const reread = () => ({
  event: "files.changed",
  payload: { repository: app.repository, paths: [""] },
});

test.each([
  [999, "isn't", 0],
  [1_000, "is", 1],
  [1_001, "is", 1],
])(
  "a repository whose watch starts after %s ms %s read again",
  async (ms, _is, times) => {
    const [start] = startsLater();
    const { repository } = app;
    const { answer, settled } = await askWaiting("files.list", { repository });
    await vi.advanceTimersByTimeAsync(999);
    for (let turn = 0; turn < 50; turn += 1) await nextTurn();
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(ms - 999);
    start?.resolve();
    expect(await answer).toEqual({ ok: true, value: ["a.py"] });
    expect(toldOf("files.changed")).toEqual(Array(times).fill(reread()));
    expect(vi.getTimerCount()).toBe(0);
  },
);

test("a search for links waits a second for all its watches together", async () => {
  const { store, workspace } = app;
  await store.add(workspace, work.fixture.shared);
  await store.add(workspace, work.fixture.base);
  const [first, second, third] = startsLater(3);
  const { answer } = await askWaiting("links.list", { workspace }, 3);
  await vi.advanceTimersByTimeAsync(500);
  first?.resolve();
  await vi.advanceTimersByTimeAsync(500);
  expect(await answer).toMatchObject({ ok: true });
  expect(toldOf("files.changed")).toEqual([]);
  second?.resolve();
  third?.resolve();
  await vi.waitFor(
    () => expect(toldOf("files.changed")).toHaveLength(2),
    SYSTEM_WAIT,
  );
  expect(follow).toHaveBeenCalledTimes(3);
});

test("a watch that fails in time fails the list, and later says so", async () => {
  const { repository } = app;
  const [first, second] = startsLater(2);
  const early = await askWaiting("files.list", { repository });
  first?.reject(new Failure(NO_MORE));
  expect(await early.answer).toEqual({ ok: false, error: NO_MORE });
  expect(app.sent).toEqual([]);

  const late = await askWaiting("files.list", { repository }, 2);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(await late.answer).toEqual({ ok: true, value: ["a.py"] });
  second?.reject(new Failure(NO_MORE));
  await nextTurn();
  expect(app.sent).toEqual([
    { event: "files.unwatched", payload: { repository, error: NO_MORE } },
  ]);
});

test("a repository is followed before a file of it is read, and stays so", async () => {
  const { repository, workspace, store } = app;
  const [start] = startsLater();
  const { answer, settled } = await askWaiting("files.read", {
    repository,
    path: "a.py",
  });
  for (let turn = 0; turn < 50; turn += 1) await nextTurn();
  expect(settled).not.toHaveBeenCalled();
  start?.resolve();
  expect(await answer).toMatchObject({ ok: true, value: { kind: "text" } });
  const other = await store.create("Other");
  await app.ask("links.list", { workspace });
  await app.ask("links.list", { workspace: other.id });
  expect(vi.mocked(follow).mock.results[0]?.value.stop).not.toBeCalled();
});

test("a file is read also in a folder that can't be followed", async () => {
  const [start] = startsLater();
  const { repository } = app;
  const { answer } = await askWaiting("files.read", {
    repository,
    path: "a.py",
  });
  start?.reject(new Failure(NO_MORE));
  expect(await answer).toMatchObject({ ok: true, value: { kind: "text" } });
});

test("a late failure in a repository never opened is a problem of its links", async () => {
  const { workspace } = app;
  const [start] = startsLater();
  const { answer } = await askWaiting("links.list", { workspace });
  await vi.advanceTimersByTimeAsync(1_000);
  await answer;
  start?.reject(new Failure(NO_MORE));
  await nextTurn();
  expect(app.sent).toEqual([reread()]);
  const again = (await app.ask("links.list", { workspace })) as {
    value: Links;
  };
  expect(again.value.problems).toMatchObject([
    { message: expect.stringContaining("can be out of date: No more.") },
  ]);
});

test("two requests at once wait for one watch, which a removal ends", async () => {
  const { repository, workspace } = app;
  const [start] = startsLater();
  const { answer, settled } = await askWaiting("files.list", { repository });
  const links = app.ask("links.list", { workspace });
  void links.then(settled);
  for (let turn = 0; turn < 50; turn += 1) await nextTurn();
  expect(settled).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1_000);
  await Promise.all([answer, links]);
  expect(follow).toHaveBeenCalledOnce();

  await app.ask("workspace.drop", { repository });
  const watch = vi.mocked(follow).mock.results[0]?.value;
  expect(watch.stop).toHaveBeenCalledOnce();
  start?.resolve();
  await nextTurn();
  expect(toldOf("files.changed")).toEqual([]);
});

test("the names of files are kept only once the watch is at work", async () => {
  const { repository, workspace } = app;
  const search = "0c5a1a5e-6df5-4a53-8d63-6b2f0d3b7a11";
  const named = async () => {
    const asked = { search, workspace, what: "files", query: "b.py" };
    app.sent.length = 0;
    await app.ask("names.search", asked);
    await vi.waitFor(
      () => expect(app.sent.at(-1)?.payload).toMatchObject({ waiting: [] }),
      SYSTEM_WAIT,
    );
    return app.sent.flatMap(
      ({ payload }) => (payload as { results?: object[] }).results ?? [],
    );
  };
  const [start] = startsLater();
  const answer = app.ask("files.list", { repository });
  await vi.waitFor(() => expect(follow).toHaveBeenCalled(), SYSTEM_WAIT);
  expect(await named()).toEqual([]);
  await work.put("b.py");
  start?.resolve();
  await answer;
  expect(await named()).toHaveLength(1);
});

test("why macOS ends the watch of a folder reaches the page, and a list starts it again", async () => {
  const real = new Following({
    script: await programWatchingWith(`(path, options, ...rest) => {
      const watcher = watch(path, options, ...rest);
      const failure = new Error("EMFILE: injected");
      // On Linux, Node watches each folder inside on its own.
      if (options?.recursive) {
        process.once("SIGUSR2", () => watcher.emit("error", failure));
      }
      return watcher;
    }`),
  });
  onTestFinished(real.endFollowing);
  const watches: ReturnType<typeof follow>[] = [];
  vi.mocked(follow).mockImplementation((...given) => {
    watches.push(real.follow(...given));
    return watches.at(-1) as ReturnType<typeof follow>;
  });
  const { ask, repository, sent } = app;
  expect(await ask("files.list", { repository })).toMatchObject({ ok: true });
  await watches[0]?.started;
  sent.length = 0;
  vi.mocked(fork).mock.results[0]?.value.kill("SIGUSR2");
  const error = {
    category: "unavailable",
    message: expect.stringContaining("EMFILE: injected"),
  };
  await vi.waitFor(
    () =>
      expect(sent).toEqual([
        { event: "files.unwatched", payload: { repository, error } },
      ]),
    SYSTEM_WAIT,
  );
  expect(await ask("files.list", { repository })).toMatchObject({ ok: true });
  await watches[1]?.started;
  expect(fork).toHaveBeenCalledOnce();
});
