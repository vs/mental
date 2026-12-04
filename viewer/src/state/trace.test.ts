import { expect, test } from "vitest";
import { snapshotOf } from "../../tests/reference.js";
import type { Node, Snapshot } from "../contract/snapshot.js";
import { index } from "./store.js";
import { related } from "./trace.js";

const store = index(snapshotOf("report-jobs"));
const UNIT = "reports/unit:reports";
const SQLALCHEMY = `${UNIT}/pin:sqlalchemy`;
const FILES = ["api", "cli", "db", "models", "tasks"].map(
  (name) => `${UNIT}#file:src/app/${name}.py`,
);

test("f12_upstream_of_sqlalchemy", () => {
  const up = related(store, SQLALCHEMY, "up");
  for (const file of FILES) {
    expect(up.has(file), file).toBe(true);
  }
  expect(up.has(SQLALCHEMY)).toBe(true);
  expect(
    up.has(`${SQLALCHEMY}#target:sqlalchemy.orm.session:Session.commit`),
  ).toBe(true);
  expect(
    up.has(`${UNIT}/site:app-tasks-generate-report-callee-s-commit-0`),
  ).toBe(true);
  expect(up.has(`${UNIT}/pin:fastapi`)).toBe(false);
  expect(up.has(`${UNIT}#file:pyproject.toml`)).toBe(false);
  expect(up.has(`${UNIT}/site:app-api-callee-fastapi`)).toBe(false);
});

test("f12_downstream_of_a_file", () => {
  const down = related(store, `${UNIT}#file:src/app/db.py`, "down");
  expect(down.has(`${UNIT}/site:app-db-callee-sessionmaker`)).toBe(true);
  expect(down.has(SQLALCHEMY)).toBe(true);
  expect(down.has(`${UNIT}#file:src/app/tasks.py`)).toBe(false);
  expect(down.has(`${UNIT}/pin:fastapi`)).toBe(false);
});

test("a node with no edges relates to itself and its ancestors", () => {
  expect(
    [...related(store, `${UNIT}#file:pyproject.toml`, "up")].sort(),
  ).toEqual(["reports", UNIT, `${UNIT}#file:pyproject.toml`].sort());
  expect(related(store, "missing", "down")).toEqual(new Set(["missing"]));
});

function node(key: string, parent: string | null): Node {
  return {
    key,
    parent,
    kind: "site",
    label: key,
    derived: false,
    fields: [],
    diagnostics: [],
  };
}

test("tracing follows edges more than one step and ends on a cycle", () => {
  const snapshot: Snapshot = {
    root: "s",
    nodes: [
      node("s", null),
      node("s/a", "s"),
      node("s/b", "s"),
      node("s/c", "s"),
    ],
    edges: [
      { from: "s/a", to: "s/b" },
      { from: "s/b", to: "s/c" },
      { from: "s/c", to: "s/a" },
    ],
    sources: [],
  };
  const cycle = index(snapshot);
  expect([...related(cycle, "s/a", "down")].sort()).toEqual([
    "s",
    "s/a",
    "s/b",
    "s/c",
  ]);
  expect([...related(cycle, "s/b", "up")].sort()).toEqual([
    "s",
    "s/a",
    "s/b",
    "s/c",
  ]);
});
