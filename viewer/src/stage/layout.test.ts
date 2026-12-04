import type { ElkNode } from "elkjs/lib/elk-api.js";
import ELK from "elkjs/lib/elk.bundled.js";
import fc from "fast-check";
import { afterEach, expect, test, vi } from "vitest";
import { snapshotOf } from "../../tests/reference.js";
import { index } from "../state/store.js";
import { initialView } from "../state/view.js";
import { browserElk, type Engine, elkLayout, keptLayout } from "./layout.js";
import { containerOf, mapStage } from "./map.js";
import type { Layout } from "./scene.js";

const UNIT = "reports/unit:reports";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Local storage with room for `room` characters, as a browser's quota. */
class Shelf implements Storage {
  readonly entries = new Map<string, string>();
  constructor(
    private readonly room = Number.POSITIVE_INFINITY,
    private readonly refuse: DOMException | null = null,
  ) {}
  get length() {
    return this.entries.size;
  }
  key(index: number) {
    return [...this.entries.keys()][index] ?? null;
  }
  getItem(key: string) {
    return this.entries.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    if (this.refuse !== null) throw this.refuse;
    const used = [...this.entries]
      .filter(([name]) => name !== key)
      .reduce((sum, [name, text]) => sum + name.length + text.length, 0);
    if (used + key.length + value.length > this.room) {
      throw new DOMException(
        "the quota has been exceeded",
        "QuotaExceededError",
      );
    }
    this.entries.set(key, value);
  }
  removeItem(key: string) {
    this.entries.delete(key);
  }
  clear() {
    this.entries.clear();
  }
}

/** Lays a graph out as a box 10 wide per child, counting the graphs it lays out. */
function counted(): Layout & { laid: string[] } {
  const laid: string[] = [];
  const layout = async (graph: ElkNode): Promise<ElkNode> => {
    laid.push(graph.id);
    return { ...graph, width: 10 * (graph.children ?? []).length, height: 10 };
  };
  return Object.assign(layout, { laid });
}

const graph = (id: string, children = 2): ElkNode => ({
  id,
  children: Array.from({ length: children }, (_, at) => ({
    id: `${id}/${at}`,
    width: 96,
    height: 32,
  })),
});

/** The names on `shelf` that hold layouts. */
const kept = (shelf: Shelf) =>
  [...shelf.entries.keys()].filter((name) => name.startsWith("mental.layout."));

test("a layout is taken from the shelf after a reload", async () => {
  const shelf = new Shelf();
  const first = counted();
  const laid = await keptLayout(first, shelf)(graph("c"));
  expect(laid).toMatchObject({ id: "c", width: 20, height: 10 });
  const reloaded = counted();
  await expect(keptLayout(reloaded, shelf)(graph("c"))).resolves.toEqual(laid);
  expect(reloaded.laid).toEqual([]);
  expect(kept(shelf)).toHaveLength(1);
});

test("a graph that changed is laid out again", async () => {
  const shelf = new Shelf();
  const layout = counted();
  const keeping = keptLayout(layout, shelf);
  await keeping(graph("c", 2));
  await expect(keeping(graph("c", 3))).resolves.toMatchObject({ width: 30 });
  expect(layout.laid).toEqual(["c", "c"]);
  expect(kept(shelf)).toHaveLength(2);
});

test("a graph asked for again while it is laid out is laid out once", async () => {
  const layout = counted();
  const keeping = keptLayout(layout, new Shelf());
  const [one, two] = await Promise.all([
    keeping(graph("c")),
    keeping(graph("c")),
  ]);
  expect(one).toBe(two);
  expect(layout.laid).toEqual(["c"]);
});

test("a layout that fails is not kept", async () => {
  const shelf = new Shelf();
  const layout = counted();
  let fail = true;
  const flaky: Layout = (asked) =>
    fail
      ? Promise.reject(new Error("the layout took longer than 10 s"))
      : layout(asked);
  const keeping = keptLayout(flaky, shelf);
  await expect(keeping(graph("c"))).rejects.toThrow("longer than 10 s");
  expect(kept(shelf)).toEqual([]);
  fail = false;
  await expect(keeping(graph("c"))).resolves.toMatchObject({ width: 20 });
  expect(layout.laid).toEqual(["c"]);
});

test("a kept layout that does not read is laid out again and replaced", async () => {
  for (const broken of ["{", "null", "5", "{}", '{"id":"another"}']) {
    const shelf = new Shelf();
    await keptLayout(counted(), shelf)(graph("c"));
    const [name] = kept(shelf);
    if (name === undefined) throw new Error("nothing was kept");
    shelf.setItem(name, broken);
    const again = counted();
    await expect(keptLayout(again, shelf)(graph("c"))).resolves.toMatchObject({
      width: 20,
    });
    expect(again.laid, broken).toEqual(["c"]);
    expect(JSON.parse(shelf.getItem(name) ?? "")).toMatchObject({ id: "c" });
  }
});

test("whatever text is kept, the graph's layout comes back and a broken one is replaced", async () => {
  const name = await (async () => {
    const shelf = new Shelf();
    await keptLayout(counted(), shelf)(graph("c"));
    return kept(shelf)[0] ?? "";
  })();
  const texts = fc.oneof(
    fc.string(),
    fc.json(),
    fc.constantFrom("5", "{}", '"c"', '{"id":"c"}', '{"id":"c","width":7}'),
  );
  await fc.assert(
    fc.asyncProperty(texts, async (text) => {
      const shelf = new Shelf();
      shelf.setItem(name, text);
      const layout = counted();
      const laid = await keptLayout(layout, shelf)(graph("c"));
      expect(laid.id).toBe("c");
      if (layout.laid.length === 0) {
        expect(laid).toEqual(JSON.parse(text));
        expect(shelf.getItem(name)).toBe(text);
      } else {
        expect(layout.laid).toEqual(["c"]);
        expect(shelf.getItem(name)).toBe(JSON.stringify(laid));
      }
    }),
  );
});

test("reading a kept layout fails only as JSON fails", async () => {
  const shelf = new Shelf();
  await keptLayout(counted(), shelf)(graph("c"));
  vi.spyOn(JSON, "parse").mockImplementation(() => {
    throw new RangeError("out of memory");
  });
  await expect(keptLayout(counted(), shelf)(graph("c"))).rejects.toThrow(
    "out of memory",
  );
});

test("a full shelf drops the kept layouts, and only them, to make room", async () => {
  const one = JSON.stringify(await counted()(graph("a"))).length + 100;
  const shelf = new Shelf(one + 120);
  shelf.setItem("theme", "light");
  const keeping = keptLayout(counted(), shelf);
  await keeping(graph("a"));
  const [first] = kept(shelf);
  await keeping(graph("b"));
  expect(kept(shelf)).toHaveLength(1);
  expect(kept(shelf)).not.toContain(first);
  expect(shelf.getItem("theme")).toBe("light");
});

test("a layout too big for the shelf is still laid out", async () => {
  const shelf = new Shelf(10);
  const layout = counted();
  await expect(keptLayout(layout, shelf)(graph("c"))).resolves.toMatchObject({
    width: 20,
  });
  expect(kept(shelf)).toEqual([]);
});

test("a shelf that fails other than full passes the error on", async () => {
  const shelf = new Shelf(
    Number.POSITIVE_INFINITY,
    new DOMException("storage is off", "SecurityError"),
  );
  await expect(keptLayout(counted(), shelf)(graph("c"))).rejects.toThrow(
    "storage is off",
  );
});

test("f8_elk_lays_out_report_jobs", async () => {
  const store = index(snapshotOf("report-jobs"));
  const scene = await mapStage(
    store,
    initialView(store),
    elkLayout(10_000, () => new ELK()),
    null,
    () => {},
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
