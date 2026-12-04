import { expect, test } from "vitest";
import { snapshotOf } from "../../tests/reference.js";
import type { Node, Snapshot } from "../contract/snapshot.js";
import type { Box, Container, PlacedScene, Point } from "../stage/scene.js";
import { index } from "../state/store.js";
import { related } from "../state/trace.js";
import type { ViewState } from "../state/view.js";
import { type DrawItem, drawList, frames } from "./drawlist.js";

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

/** s holds a (open, holding a1) and b; an edge runs from a1 to b. */
const snapshot: Snapshot = {
  root: "s",
  nodes: [
    node("s", null, { kind: "system", derived: true }),
    node("s/a", "s", { kind: "file", derived: true, label: "src/app.py" }),
    node("s/a/one", "s/a", { unresolved: "no_type" }),
    node("s/b", "s", {
      kind: "pin",
      label: "a-very-long-package-name-that-is-cut 1.0",
    }),
    node("s/c", "s", {
      anchor: {
        path: "x",
        lines: [1, 1],
        quote: "q",
        status: { state: "broken" },
      },
    }),
    node("s/d", "s", {
      anchor: {
        path: "x",
        lines: [2, 2],
        quote: "q",
        status: { state: "moved", lines: [3, 3] },
      },
    }),
  ],
  edges: [{ from: "s/a/one", to: "s/b" }],
  sources: [],
};
const store = index(snapshot);

const BUNDLE_POINTS: [Point, ...Point[]] = [
  { x: 200, y: 50 },
  { x: 250, y: 50 },
  { x: 300, y: 50 },
];

function sceneWith(open: boolean): PlacedScene {
  const box = (key: string, x: number, extra = {}): Box => ({
    key,
    x,
    y: 0,
    width: 200,
    height: 100,
    open: false,
    problems: store.problems(key),
    ...extra,
  });
  const containers = new Map<string, Container>([
    [
      "s",
      {
        key: "s",
        width: 1000,
        height: 200,
        boxes: [
          box("s/a", 0, { open }),
          box("s/b", 300),
          box("s/c", 600),
          box("s/d", 800),
        ],
        ports: [{ id: "p", box: "s/b", x: 300, y: 50, side: "west" }],
        bundles: [
          { id: "w", from: "s/a", to: "s/b", count: 2, points: BUNDLE_POINTS },
        ],
      },
    ],
  ]);
  if (open) {
    containers.set("s/a", {
      key: "s/a",
      width: 400,
      height: 100,
      boxes: [
        {
          key: "s/a/one",
          x: 24,
          y: 24,
          width: 120,
          height: 32,
          open: false,
          problems: 1,
        },
      ],
      ports: [],
      bundles: [],
    });
  }
  return { root: "s", containers };
}

const view = (focus: string): ViewState => ({
  focus,
  open: new Set(["s", "s/a"]),
  trace: null,
});

function styleOf(items: DrawItem[], key: string) {
  return items.find(
    (item): item is Extract<DrawItem, { kind: "rect" }> =>
      item.kind === "rect" && item.key === key,
  )?.style;
}

test("f10_draw_list_names_styles_only", () => {
  const items = drawList(sceneWith(true), store, view("s"), null);
  for (const item of items) {
    expect(JSON.stringify(item)).not.toMatch(/#[0-9a-f]{3,8}|font/i);
  }
  expect(items.map((item) => item.kind)).toContain("frame");
  expect(items.filter((item) => item.kind === "line")).toEqual([
    {
      kind: "line",
      container: "s",
      id: "w",
      points: BUNDLE_POINTS,
      style: "bundle",
    },
  ]);
  expect(items).toContainEqual({
    kind: "text",
    container: "s",
    x: 204,
    y: 36,
    text: "2",
    style: "bundle",
  });
  expect(items).toContainEqual({
    kind: "rect",
    container: "s",
    key: "s/b",
    x: 297,
    y: 47,
    width: 6,
    height: 6,
    style: "port",
  });
  expect(items).toContainEqual({
    kind: "text",
    container: "s",
    x: 308,
    y: 8,
    text: "a-very-long-package-name-…",
    style: "pin",
  });
});

test("f10_focus_and_dimmed_styles", () => {
  const plain = drawList(sceneWith(false), store, view("s/b"), null);
  expect(styleOf(plain, "s/b")).toBe("focus");
  expect(plain.find((item) => item.kind === "line")?.style).toBe(
    "bundle-focus",
  );
  const traced = drawList(
    sceneWith(false),
    store,
    view("s/b"),
    new Set(["s", "s/b"]),
  );
  expect(styleOf(traced, "s/a")).toBe("dimmed");
  expect(styleOf(traced, "s/b")).toBe("focus");
  expect(traced.find((item) => item.kind === "line")?.style).toBe("dimmed");
  const up = related(store, "s/b", "up");
  const tracedUp = drawList(sceneWith(false), store, view("s/c"), up);
  expect(styleOf(tracedUp, "s/a")).toBe("derived");
  expect(styleOf(tracedUp, "s/d")).toBe("dimmed");
});

test("f10_problem_marker_on_closed_box", () => {
  const closed = drawList(sceneWith(false), store, view("s"), null);
  expect(
    closed.filter((item) => item.kind === "rect" && item.style === "problem"),
  ).toEqual([
    {
      kind: "rect",
      container: "s",
      key: "s/a",
      x: 190.5,
      y: -8,
      width: 19,
      height: 16,
      style: "problem",
    },
    {
      kind: "rect",
      container: "s",
      key: "s/c",
      x: 790.5,
      y: -8,
      width: 19,
      height: 16,
      style: "problem",
    },
    {
      kind: "rect",
      container: "s",
      key: "s/d",
      x: 990.5,
      y: -8,
      width: 19,
      height: 16,
      style: "problem",
    },
  ]);
  expect(closed).toContainEqual({
    kind: "text",
    container: "s",
    x: 196.5,
    y: -6,
    text: "1",
    style: "problem",
  });
  const open = drawList(sceneWith(true), store, view("s"), null);
  const markers = open.filter(
    (item) => item.kind === "rect" && item.style === "problem",
  );
  expect(markers.map((item) => (item.kind === "rect" ? item.key : ""))).toEqual(
    ["s/c", "s/d", "s/a/one"],
  );
});

test("f10_derived_nodes_use_derived_style", () => {
  const items = drawList(sceneWith(false), store, view("s"), null);
  expect(styleOf(items, "s/a")).toBe("derived");
  expect(styleOf(items, "s/b")).toBe("pin");
  expect(styleOf(items, "s/c")).toBe("broken");
  expect(styleOf(items, "s/d")).toBe("moved");
});

test("a bundle of one edge has no count", () => {
  const scene = sceneWith(false);
  const root = scene.containers.get("s");
  if (root === undefined || "failed" in root) throw new Error("no root");
  const single = {
    ...root,
    bundles: root.bundles.map((bundle) => ({ ...bundle, count: 1 })),
  };
  const items = drawList(
    { ...scene, containers: new Map([["s", single]]) },
    store,
    view("s"),
    null,
  );
  expect(
    items.filter(
      (item) =>
        item.kind === "text" && item.text === "1" && item.style === "bundle",
    ),
  ).toEqual([]);
  expect(items.filter((item) => item.kind === "line")).toHaveLength(1);
});

test("a box the store lacks is drawn as derived, under its key", () => {
  const other = index({
    ...snapshot,
    nodes: snapshot.nodes.filter((n) => n.key !== "s/b"),
  });
  const items = drawList(sceneWith(false), other, view("s"), null);
  expect(styleOf(items, "s/b")).toBe("derived");
  expect(items).toContainEqual({
    kind: "text",
    container: "s",
    x: 308,
    y: 8,
    text: "s/b",
    style: "derived",
  });
});

test("an open box's container is framed under its label, scaled to fit, never up", () => {
  const placed = frames(sceneWith(true));
  expect(placed.get("s/a")).toEqual({ parent: "s", x: 4, y: 22, scale: 0.48 });
  const small = sceneWith(true);
  const inner = small.containers.get("s/a");
  if (inner === undefined || "failed" in inner)
    throw new Error("no inner container");
  const containers = new Map(small.containers);
  containers.set("s/a", { ...inner, width: 100, height: 50 });
  expect(frames({ ...small, containers }).get("s/a")).toEqual({
    parent: "s",
    x: 50,
    y: 22,
    scale: 1,
  });
});

test("a container that failed is noted in its open box and draws nothing inside", () => {
  const scene = sceneWith(true);
  const containers = new Map(scene.containers);
  containers.set("s/a", {
    key: "s/a",
    failed: "the layout took longer than 10 s",
    boxes: 1,
  });
  const items = drawList({ ...scene, containers }, store, view("s"), null);
  expect(items).toContainEqual({
    kind: "text",
    container: "s",
    x: 8,
    y: 26,
    text: "1 boxes could not be laid…",
    style: "problem",
  });
  expect(items.some((item) => item.container === "s/a")).toBe(false);
  expect(frames({ ...scene, containers }).size).toBe(0);
  const rootFailed = new Map([["s", { key: "s", failed: "x", boxes: 4 }]]);
  expect(
    drawList({ root: "s", containers: rootFailed }, store, view("s"), null),
  ).toEqual([]);
  expect(frames({ root: "s", containers: rootFailed }).size).toBe(0);
});

test("an open box whose container is still being laid out says so", () => {
  const scene = sceneWith(true);
  const containers = new Map(scene.containers);
  containers.delete("s/a");
  const items = drawList({ ...scene, containers }, store, view("s"), null);
  expect(items).toContainEqual({
    kind: "text",
    container: "s",
    x: 8,
    y: 26,
    text: "laying out…",
    style: "derived",
  });
  expect(items.some((item) => item.container === "s/a")).toBe(false);
  const closed = drawList(sceneWith(false), store, view("s"), null);
  expect(
    closed.some((item) => item.kind === "text" && item.text === "laying out…"),
  ).toBe(false);
});

test("report-jobs draws every box of the unit and its bundles", () => {
  const reportJobs = index(snapshotOf("report-jobs"));
  const unit = "reports/unit:reports";
  const scene: PlacedScene = {
    root: "reports",
    containers: new Map([
      [
        "reports",
        {
          key: "reports",
          width: 900,
          height: 900,
          boxes: [
            {
              key: unit,
              x: 0,
              y: 0,
              width: 800,
              height: 800,
              open: true,
              problems: 7,
            },
          ],
          ports: [],
          bundles: [],
        },
      ],
      [
        unit,
        {
          key: unit,
          width: 800,
          height: 800,
          boxes: [
            {
              key: `${unit}/pin:amqp`,
              x: 0,
              y: 0,
              width: 100,
              height: 32,
              open: false,
              problems: 0,
            },
          ],
          ports: [],
          bundles: [],
        },
      ],
    ]),
  };
  const items = drawList(
    scene,
    reportJobs,
    { focus: "reports", open: new Set(["reports", unit]), trace: null },
    null,
  );
  expect(styleOf(items, unit)).toBe("unit");
  expect(items).toContainEqual({
    kind: "frame",
    container: unit,
    parent: "reports",
    x: 13,
    y: 22,
    scale: 0.9675,
  });
});
