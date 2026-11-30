import { expect, test } from "vitest";
import { snapshotOf } from "../../tests/reference.js";
import type { Snapshot } from "../contract/snapshot.js";
import { reconcile, reload } from "./reload.js";
import { index } from "./store.js";
import { focusOn, initialView } from "./view.js";

const UNIT = "reports/unit:reports";
const TASKS = `${UNIT}#file:src/app/tasks.py`;
const COMMIT = `${UNIT}/site:app-tasks-generate-report-callee-s-commit-0`;

/** report-jobs without the site at `key`. */
function without(key: string): Snapshot {
  const snapshot = snapshotOf("report-jobs");
  return {
    ...snapshot,
    nodes: snapshot.nodes.filter((node) => node.key !== key),
    edges: snapshot.edges.filter((edge) => edge.from !== key),
  };
}

test("f14_reload_keeps_focus", () => {
  const previous = index(snapshotOf("report-jobs"));
  const view = {
    ...focusOn(initialView(previous), previous, COMMIT),
    trace: "up" as const,
  };
  const next = index(snapshotOf("report-jobs"));
  expect(reconcile(view, previous, next)).toEqual({ view, gone: null });
});

test("f14_reload_moves_focus_to_ancestor", () => {
  const previous = index(snapshotOf("report-jobs"));
  const view = focusOn(initialView(previous), previous, COMMIT);
  const next = index(without(COMMIT));
  const { view: moved, gone } = reconcile(
    { ...view, open: new Set([...view.open, "dropped"]) },
    previous,
    next,
  );
  expect(gone).toBe(COMMIT);
  expect(moved.focus).toBe(TASKS);
  expect([...moved.open].sort()).toEqual(["reports", UNIT, TASKS].sort());
});

test("a focus none of whose ancestors are left goes to the root", () => {
  const previous = index(snapshotOf("report-jobs"));
  const view = focusOn(initialView(previous), previous, COMMIT);
  const other: Snapshot = {
    root: "shop",
    nodes: [
      {
        key: "shop",
        parent: null,
        kind: "system",
        label: "shop",
        derived: true,
        fields: [],
        diagnostics: [],
      },
    ],
    edges: [],
    sources: [],
  };
  expect(reconcile(view, previous, index(other)).view.focus).toBe("shop");
});

test("the first snapshot opens as at first", () => {
  const snapshot = snapshotOf("report-jobs");
  const loaded = reload(null, { snapshot });
  expect(loaded.error).toBeNull();
  expect(loaded.gone).toBeNull();
  expect(loaded.loaded?.view).toEqual(initialView(index(snapshot)));
});

test("a later snapshot keeps the view where it can", () => {
  const first = reload(null, { snapshot: snapshotOf("report-jobs") }).loaded;
  expect(first).not.toBeNull();
  if (first === null) return;
  const current = { ...first, view: focusOn(first.view, first.store, COMMIT) };
  const next = reload(current, { snapshot: without(COMMIT) });
  expect(next.gone).toBe(COMMIT);
  expect(next.loaded?.view.focus).toBe(TASKS);
});

test("f14_bad_reload_keeps_last_snapshot", () => {
  const first = reload(null, { snapshot: snapshotOf("report-jobs") }).loaded;
  const failed = reload(first, { error: "the model has no build unit" });
  expect(failed.loaded).toBe(first);
  expect(failed.error).toBe("the model has no build unit");
  expect(failed.gone).toBeNull();
  expect(reload(null, { error: "e" }).loaded).toBeNull();
});
