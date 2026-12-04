// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { snapshotOf } from "../../tests/reference.js";
import type { Snapshot } from "../contract/snapshot.js";
import type { ProjectSource } from "../core/source.js";
import type { Store } from "../state/store.js";
import { focusOn, initialView } from "../state/view.js";
import { type Build, useModel } from "./useModel.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const UNIT = "reports/unit:reports";
const COMMIT = `${UNIT}/site:app-tasks-generate-report-callee-s-commit-0`;

/** A source whose revision and answers the test sets. */
function fakeSource(revision: string | null = "r1") {
  const state = {
    revision,
    loads: 0,
    down: null as unknown,
    loadFails: null as unknown,
  };
  const source: ProjectSource = {
    load: async () => {
      state.loads += 1;
      if (state.loadFails !== null) throw state.loadFails;
      return {
        files: [{ path: "x", text: `${state.loads}` }],
        dir: "/p",
        revision: state.revision,
      };
    },
    revision: async () => {
      if (state.down !== null) throw state.down;
      return state.revision;
    },
  };
  return { source, state };
}

const start = (store: Store) => ({ view: initialView(store), gone: null });
/** A build that gives report-jobs; one function, so the hook does not start over. */
const reportJobs: Build = async () => snapshotOf("report-jobs");

async function tick(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

test("the first model opens as `start` says, and stays until the revision changes", async () => {
  const { source, state } = fakeSource();
  const build: Build = vi.fn(async () => snapshotOf("report-jobs"));
  const atCommit = (store: Store) => ({
    view: focusOn(initialView(store), store, COMMIT),
    gone: "old",
  });
  const { result } = renderHook(() => useModel(source, build, atCommit));
  await tick();
  expect(result.current[0].loaded?.view.focus).toBe(COMMIT);
  expect(result.current[0]).toMatchObject({
    dir: "/p",
    error: null,
    offline: null,
    gone: "old",
  });
  await tick(3000);
  expect(state.loads).toBe(1);
  state.revision = "r2";
  await tick(1000);
  expect(state.loads).toBe(2);
  expect(result.current[0].loaded?.view.focus).toBe(COMMIT);
});

test("f14_reload_keeps_focus through a rebuild that removes it, moving to what held it", async () => {
  const { source, state } = fakeSource();
  const full = snapshotOf("report-jobs");
  const without: Snapshot = {
    ...full,
    nodes: full.nodes.filter((node) => node.key !== COMMIT),
    edges: full.edges.filter((edge) => edge.from !== COMMIT),
  };
  let next = full;
  const build: Build = async () => next;
  const { result } = renderHook(() => useModel(source, build, start));
  await tick();
  const store = result.current[0].loaded?.store;
  if (store === undefined) throw new Error("not loaded");
  act(() => result.current[1](focusOn(initialView(store), store, COMMIT)));
  expect(result.current[0].loaded?.view.focus).toBe(COMMIT);
  next = without;
  state.revision = "r2";
  await tick(1000);
  expect(result.current[0].loaded?.view.focus).toBe(
    `${UNIT}#file:src/app/tasks.py`,
  );
  expect(result.current[0].gone).toBe(COMMIT);
  act(() =>
    result.current[1]({
      ...(result.current[0].loaded?.view ?? initialView(store)),
      trace: "up",
    }),
  );
  expect(result.current[0].gone).toBeNull();
});

test("a build the core rejects keeps the last model and says why", async () => {
  const { source, state } = fakeSource();
  let fail: unknown = null;
  const build: Build = async () => {
    if (fail !== null) throw fail;
    return snapshotOf("report-jobs");
  };
  const { result } = renderHook(() => useModel(source, build, start));
  await tick();
  const first = result.current[0].loaded;
  fail = new Error("the model has no build unit");
  state.revision = "r2";
  await tick(1000);
  expect(result.current[0].loaded).toBe(first);
  expect(result.current[0].error).toBe("the model has no build unit");
  fail = "not an Error";
  state.revision = "r3";
  await tick(1000);
  expect(result.current[0].error).toBe("not an Error");
});

test("a source that stops answering is asked again every second", async () => {
  const { source, state } = fakeSource();
  const { result } = renderHook(() => useModel(source, reportJobs, start));
  await tick();
  state.down = new Error("cannot reach mentaldbg serve");
  await tick(1000);
  expect(result.current[0].offline).toBe("cannot reach mentaldbg serve");
  expect(result.current[0].loaded).not.toBeNull();
  state.down = "gone";
  await tick(1000);
  expect(result.current[0].offline).toBe("gone");
  state.down = null;
  await tick(1000);
  expect(result.current[0].offline).toBeNull();
});

test("a first load that fails is tried again until it works", async () => {
  const { source, state } = fakeSource();
  state.loadFails = new Error("cannot reach mentaldbg serve");
  const { result } = renderHook(() => useModel(source, reportJobs, start));
  await tick();
  expect(result.current[0]).toMatchObject({
    loaded: null,
    offline: "cannot reach mentaldbg serve",
  });
  state.loadFails = null;
  await tick(1000);
  expect(result.current[0].loaded).not.toBeNull();
  expect(result.current[0].offline).toBeNull();
});

test("a folder, which cannot tell a change, is read once", async () => {
  const { source, state } = fakeSource(null);
  renderHook(() => useModel(source, reportJobs, start));
  await tick(5000);
  expect(state.loads).toBe(1);
});

test("a view set before any model is ignored, and a slow tick is not run twice", async () => {
  let release = () => {};
  const source: ProjectSource = {
    load: () =>
      new Promise((resolve) => {
        release = () => resolve({ files: [], dir: null, revision: "r" });
      }),
    revision: async () => "r",
  };
  const { result, unmount } = renderHook(() =>
    useModel(source, reportJobs, start),
  );
  act(() => result.current[1](initialView(index0())));
  expect(result.current[0].loaded).toBeNull();
  await tick(3000);
  release();
  await tick();
  expect(result.current[0].loaded).not.toBeNull();
  unmount();
});

test("a source stopped when the page leaves says nothing", async () => {
  const source: ProjectSource = {
    load: (signal) =>
      new Promise((_resolve, reject) =>
        signal.addEventListener("abort", () => reject(new Error("aborted"))),
      ),
    revision: async () => "r",
  };
  const { result, unmount } = renderHook(() =>
    useModel(source, reportJobs, start),
  );
  await tick();
  const before = result.current[0];
  unmount();
  await tick();
  expect(before.offline).toBeNull();
});

function index0() {
  return {
    root: "s",
    nodes: [],
    node: () => undefined,
    children: () => [],
    ancestors: () => [],
    out: () => [],
    into: () => [],
    source: () => undefined,
    problems: () => 0,
  } satisfies Store;
}
