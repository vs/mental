import type { ElkNode } from "elkjs/lib/elk-api.js";
import ELK from "elkjs/lib/elk.bundled.js";
import { afterEach, expect, test, vi } from "vitest";
import { snapshotOf } from "../../tests/reference.js";
import { index } from "../state/store.js";
import { initialView } from "../state/view.js";
import { browserElk, type Engine, elkLayout } from "./layout.js";
import { containerOf, mapStage } from "./map.js";

const UNIT = "reports/unit:reports";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("f8_elk_lays_out_report_jobs", async () => {
  const store = index(snapshotOf("report-jobs"));
  const scene = await mapStage(
    store,
    initialView(store),
    elkLayout(10_000, () => new ELK()),
    null,
  );
  const unit = scene.containers.get(UNIT);
  if (unit === undefined || "failed" in unit)
    throw new Error("the unit is not laid out");
  expect(unit.boxes).toHaveLength(51);
  expect(unit.width).toBeGreaterThan(0);
  for (const box of unit.boxes) {
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(unit.width);
  }
  for (const [a, b] of unit.boxes.flatMap((a, i) =>
    unit.boxes.slice(i + 1).map((b) => [a, b] as const),
  )) {
    const apart =
      a.x + a.width <= b.x ||
      b.x + b.width <= a.x ||
      a.y + a.height <= b.y ||
      b.y + b.height <= a.y;
    expect(apart, `${a.key} and ${b.key} overlap`).toBe(true);
  }
  for (const bundle of unit.bundles) {
    expect(bundle.points.length).toBeGreaterThanOrEqual(2);
    for (const [p, q] of bundle.points
      .slice(1)
      .map((q, i) => [bundle.points[i], q] as const)) {
      const straight = (a = 0, b = 0) => Math.abs(a - b) < 1e-6;
      expect(straight(p?.x, q.x) || straight(p?.y, q.y), "orthogonal").toBe(
        true,
      );
    }
  }
});

test("f8_ports_lie_on_boundaries", async () => {
  const port = (id: string, side: string) => ({
    id,
    width: 0,
    height: 0,
    layoutOptions: { "elk.port.side": side },
  });
  const graph: ElkNode = {
    id: "c",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": "RIGHT",
      "elk.edgeRouting": "ORTHOGONAL",
    },
    children: [
      {
        id: "a",
        width: 120,
        height: 60,
        layoutOptions: { "elk.portConstraints": "FIXED_SIDE" },
        ports: [port("a.out", "EAST"), port("a.up", "NORTH")],
      },
      {
        id: "b",
        width: 120,
        height: 60,
        layoutOptions: { "elk.portConstraints": "FIXED_SIDE" },
        ports: [port("b.in", "WEST"), port("b.down", "SOUTH")],
      },
    ],
    edges: [
      { id: "e1", sources: ["a.out"], targets: ["b.in"] },
      { id: "e2", sources: ["a.up"], targets: ["b.down"] },
    ],
  };
  const laid = await elkLayout(10_000, () => new ELK())(graph);
  const container = containerOf(
    "c",
    laid,
    new Map([
      ["e1", { from: "a", to: "b", count: 1 }],
      ["e2", { from: "a", to: "b", count: 2 }],
    ]),
    () => 0,
  );
  if ("failed" in container) throw new Error("not laid out");
  expect(container.ports.map((p) => [p.id, p.side]).sort()).toEqual([
    ["a.out", "east"],
    ["a.up", "north"],
    ["b.down", "south"],
    ["b.in", "west"],
  ]);
  for (const p of container.ports) {
    const box = container.boxes.find((b) => b.key === p.box);
    if (box === undefined) throw new Error(`no box ${p.box}`);
    const onX = p.x === box.x || p.x === box.x + box.width;
    const onY = p.y === box.y || p.y === box.y + box.height;
    const within =
      p.x >= box.x &&
      p.x <= box.x + box.width &&
      p.y >= box.y &&
      p.y <= box.y + box.height;
    expect(within && (onX || onY), `${p.id} on its box's edge`).toBe(true);
  }
  for (const bundle of container.bundles) {
    const start = container.ports.find((p) => p.id === bundle.fromPort);
    const end = container.ports.find((p) => p.id === bundle.toPort);
    expect(bundle.points[0]).toEqual({ x: start?.x, y: start?.y });
    expect(bundle.points.at(-1)).toEqual({ x: end?.x, y: end?.y });
  }
  expect(container.bundles.map((w) => w.count).sort()).toEqual([1, 2]);
});

test("layout_times_out", async () => {
  vi.useFakeTimers();
  const stopped: string[] = [];
  const engines: Engine[] = [
    {
      layout: () => new Promise(() => {}),
      terminateWorker: () => stopped.push("first"),
    },
    {
      layout: (graph) => Promise.resolve({ ...graph, width: 1 }),
      terminateWorker: () => stopped.push("second"),
    },
  ];
  const layout = elkLayout(
    10_000,
    () => engines.shift() ?? (engines[0] as Engine),
  );
  const slow = layout({ id: "g" });
  vi.advanceTimersByTime(10_000);
  await expect(slow).rejects.toThrow("the layout took longer than 10 s");
  expect(stopped).toEqual(["first"]);
  await expect(layout({ id: "g" })).resolves.toEqual({ id: "g", width: 1 });
});

test("a layout that fails passes its error on", async () => {
  const layout = elkLayout(10_000, () => ({
    layout: () => Promise.reject(new Error("bad graph")),
    terminateWorker: () => {},
  }));
  await expect(layout({ id: "g" })).rejects.toThrow("bad graph");
});

test("in the browser, ELK runs in a worker of its own", () => {
  const made: (string | URL)[] = [];
  vi.stubGlobal(
    "Worker",
    class {
      constructor(url: string | URL) {
        made.push(url);
      }
      postMessage() {}
      terminate() {}
    },
  );
  const engine = browserElk();
  expect(made).toHaveLength(1);
  expect(String(made[0])).toContain("elk-worker");
  engine.terminateWorker();
});
