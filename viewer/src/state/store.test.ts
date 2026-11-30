import { expect, test } from "vitest";
import { snapshotOf } from "../../tests/reference.js";
import type { Node, Snapshot } from "../contract/snapshot.js";
import { index } from "./store.js";

const UNIT = "reports/unit:reports";
const TASKS = `${UNIT}#file:src/app/tasks.py`;
const COMMIT = `${UNIT}/site:app-tasks-generate-report-callee-s-commit-0`;
const SQLALCHEMY = `${UNIT}/pin:sqlalchemy`;
const SESSION_COMMIT = `${SQLALCHEMY}#target:sqlalchemy.orm.session:Session.commit`;

test("the tree follows each node's parent", () => {
  const store = index(snapshotOf("report-jobs"));
  expect(store.root).toBe("reports");
  expect(store.children("reports").map((node) => node.key)).toEqual([UNIT]);
  expect(store.node(COMMIT)?.label).toBe("callee s.commit()");
  expect(store.node("missing")).toBeUndefined();
  expect(store.ancestors(COMMIT)).toEqual([TASKS, UNIT, "reports"]);
  expect(store.ancestors("reports")).toEqual([]);
  expect(store.children(COMMIT)).toEqual([]);
  expect(store.children("missing")).toEqual([]);
  expect(store.children(UNIT).map((node) => node.key)).toContain(SQLALCHEMY);
});

test("out and into reach through containers", () => {
  const store = index(snapshotOf("report-jobs"));
  const commit = { from: COMMIT, to: SESSION_COMMIT };
  expect(store.out(COMMIT)).toEqual([commit]);
  expect(store.into(SESSION_COMMIT)).toContainEqual(commit);
  expect(store.into(SQLALCHEMY)).toHaveLength(54);
  expect(store.out(TASKS)).toContainEqual(commit);
  expect(
    store
      .out(TASKS)
      .every((edge) => edge.from.startsWith(`${UNIT}/site:app-tasks-`)),
  ).toBe(true);
  expect(store.into(TASKS)).toEqual([]);
  expect(store.out("missing")).toEqual([]);
  expect(store.out(TASKS)).toBe(store.out(TASKS));
});

test("sources are found by path", () => {
  const store = index(snapshotOf("report-jobs"));
  expect(store.source("src/app/tasks.py")).toContain("def generate_report");
  expect(store.source("src/none.py")).toBeUndefined();
});

function node(
  key: string,
  parent: string | null,
  extra: Partial<Node> = {},
): Node {
  return {
    key,
    parent,
    kind: "site",
    label: key,
    derived: false,
    fields: [],
    diagnostics: [],
    ...extra,
  };
}

test("f9_problems_counts_all_three_kinds", () => {
  const diagnostic = {
    code: "syntax-error",
    severity: "warning" as const,
    message: "m",
  };
  const snapshot: Snapshot = {
    root: "s",
    nodes: [
      node("s", null, { kind: "system" }),
      node("s/unit:u", "s", {
        kind: "unit",
        diagnostics: [diagnostic, diagnostic],
      }),
      node("s/unit:u/site:a", "s/unit:u", { unresolved: "no_type" }),
      node("s/unit:u/site:b", "s/unit:u", {
        anchor: {
          path: "a.py",
          lines: [1, 1],
          quote: "x",
          status: { state: "broken" },
        },
      }),
      node("s/unit:u/site:c", "s/unit:u", {
        anchor: {
          path: "a.py",
          lines: [2, 2],
          quote: "y",
          status: { state: "moved", lines: [3, 3] },
        },
      }),
      node("s/unit:u/site:d", "s/unit:u", {
        anchor: {
          path: "a.py",
          lines: [4, 4],
          quote: "z",
          status: { state: "exact" },
        },
      }),
    ],
    edges: [],
    sources: [],
  };
  const store = index(snapshot);
  expect(store.problems("s/unit:u/site:a")).toBe(1);
  expect(store.problems("s/unit:u/site:b")).toBe(1);
  expect(store.problems("s/unit:u/site:c")).toBe(1);
  expect(store.problems("s/unit:u/site:d")).toBe(0);
  expect(store.problems("s/unit:u")).toBe(5);
  expect(store.problems("s")).toBe(5);
  expect(store.problems("missing")).toBe(0);
});

test("report-jobs has its seven unresolved sites as problems", () => {
  expect(index(snapshotOf("report-jobs")).problems("reports")).toBe(7);
});

/** A model of 5,000 sites in 500 files, each site calling into one of 40 pins. */
function large(): Snapshot {
  const unit = "big/unit:big";
  const node = (key: string, kind: Node["kind"], parent: string): Node => ({
    key,
    kind,
    parent,
    label: key,
    derived: kind !== "site" && kind !== "pin",
    diagnostics: [],
    fields: [],
  });
  const nodes: Node[] = [
    { ...node("big", "system", ""), parent: null },
    node(unit, "unit", "big"),
  ];
  const edges: Snapshot["edges"] = [];
  for (let pin = 0; pin < 40; pin += 1) {
    nodes.push(node(`${unit}/pin:p${pin}`, "pin", unit));
    nodes.push(
      node(`${unit}/pin:p${pin}#target:t`, "target", `${unit}/pin:p${pin}`),
    );
  }
  for (let file = 0; file < 500; file += 1) {
    const path = `${unit}#file:f${file}.py`;
    nodes.push(node(path, "file", unit));
    for (let slot = 0; slot < 10; slot += 1) {
      const site = `${unit}/site:f${file}-s${slot}`;
      nodes.push(node(site, "site", path));
      edges.push({
        from: site,
        to: `${unit}/pin:p${(file + slot) % 40}#target:t`,
      });
    }
  }
  return { root: "big", nodes, edges, sources: [] };
}

test("every node's edges on a 5,000-site model take well under a second", () => {
  const store = index(large());
  const started = performance.now();
  let reached = 0;
  for (const node of store.nodes) {
    reached += store.out(node.key).length + store.into(node.key).length;
  }
  const took = performance.now() - started;
  // Each edge counts at both its ends and at every ancestor of each: four
  // keys from a site to the system, four from a target.
  expect(reached).toBe(5000 * (4 + 4));
  expect(took).toBeLessThan(1000);
});
