import type { ElkNode } from "elkjs/lib/elk-api.js";
import fc from "fast-check";
import { expect, test } from "vitest";
import { snapshotOf } from "../../tests/reference.js";
import type { Node, Snapshot } from "../contract/snapshot.js";
import { index, type Key, type Store } from "../state/store.js";
import { focusOn, initialView, toggle, type ViewState } from "../state/view.js";
import { mapStage } from "./map.js";
import type { Box, Container, Layout, PlacedScene } from "./scene.js";

const UNIT = "reports/unit:reports";
const TASKS = `${UNIT}#file:src/app/tasks.py`;

/** Places a graph's children in a row, and each edge as a straight line. */
function rowLayout(): Layout & { graphs: ElkNode[] } {
  const graphs: ElkNode[] = [];
  const layout = async (graph: ElkNode): Promise<ElkNode> => {
    graphs.push(graph);
    const children = (graph.children ?? []).map((child, at) => ({
      ...child,
      x: at * 300,
      y: 0,
    }));
    const place = new Map(children.map((child) => [child.id, child]));
    const edges = (graph.edges ?? []).map((edge) => {
      const from = place.get(edge.sources[0] ?? "");
      const to = place.get(edge.targets[0] ?? "");
      return {
        ...edge,
        sections: [
          {
            id: `${edge.id}-s`,
            startPoint: { x: (from?.x ?? 0) + (from?.width ?? 0), y: 10 },
            endPoint: { x: to?.x ?? 0, y: 10 },
          },
        ],
      };
    });
    return {
      ...graph,
      children,
      edges,
      width: children.length * 300,
      height: 100,
    };
  };
  return Object.assign(layout, { graphs });
}

function laidOut(scene: PlacedScene, key: Key) {
  const container = scene.containers.get(key);
  if (container === undefined || "failed" in container) {
    throw new Error(`${key} is not laid out`);
  }
  return container;
}

/** Nothing to do with a scene shown before the stage finishes. */
const ignore = () => {};

test("f8_closed_unit_shows_files_pins_stdlib_modules", async () => {
  const store = index(snapshotOf("report-jobs"));
  const scene = await mapStage(
    store,
    initialView(store),
    rowLayout(),
    null,
    ignore,
  );
  expect(scene.root).toBe("reports");
  expect([...scene.containers.keys()]).toEqual(["reports", UNIT]);
  const unit = laidOut(scene, UNIT);
  const kinds = unit.boxes.map((box) => store.node(box.key)?.kind);
  expect(new Set(kinds)).toEqual(new Set(["file", "pin", "stdlib", "module"]));
  expect(unit.boxes).toHaveLength(7 + 40 + 1 + 3);
  expect(unit.boxes.every((box) => !box.open)).toBe(true);
  const pairs = unit.bundles.map((bundle) => `${bundle.from} ${bundle.to}`);
  expect(new Set(pairs).size).toBe(pairs.length);
  expect(unit.bundles.reduce((sum, bundle) => sum + bundle.count, 0)).toBe(133);
  const tasksToSqlalchemy = unit.bundles.find(
    (bundle) => bundle.from === TASKS && bundle.to === `${UNIT}/pin:sqlalchemy`,
  );
  expect(tasksToSqlalchemy?.count).toBeGreaterThan(1);
  expect(tasksToSqlalchemy?.points).toHaveLength(2);
  const system = laidOut(scene, "reports");
  expect(system.boxes.map((box) => [box.key, box.open])).toEqual([
    [UNIT, true],
  ]);
  expect(
    laidOut(scene, UNIT).boxes.find((box) => box.key === TASKS)?.problems,
  ).toBe(store.problems(TASKS));
});

test("each container is shown as soon as its layout arrives", async () => {
  const store = index(snapshotOf("report-jobs"));
  const row = rowLayout();
  let releaseUnit = () => {};
  const layout: Layout = (graph) =>
    graph.id === UNIT
      ? new Promise((resolve) => {
          releaseUnit = () => resolve(row(graph));
        })
      : row(graph);
  const shownScenes: PlacedScene[] = [];
  const done = mapStage(store, initialView(store), layout, null, (scene) =>
    shownScenes.push(scene),
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(shownScenes.map((scene) => [...scene.containers.keys()])).toEqual([
    ["reports"],
  ]);
  releaseUnit();
  const scene = await done;
  expect(shownScenes.map((scene) => [...scene.containers.keys()])).toEqual([
    ["reports"],
    ["reports", UNIT],
  ]);
  expect(shownScenes.at(-1)).toEqual(scene);
});

test("f8_opening_a_file_moves_nothing_else", async () => {
  const store = index(snapshotOf("report-jobs"));
  const layout = rowLayout();
  const before = await mapStage(
    store,
    initialView(store),
    layout,
    null,
    ignore,
  );
  const laidOutBefore = layout.graphs.length;
  const view = toggle(initialView(store), TASKS);
  const after = await mapStage(store, view, layout, before, ignore);
  expect(layout.graphs.length - laidOutBefore).toBe(1);
  expect(layout.graphs.at(-1)?.id).toBe(TASKS);
  const place = (box: Box) => [box.key, box.x, box.y, box.width, box.height];
  expect(laidOut(after, UNIT).boxes.map(place)).toEqual(
    laidOut(before, UNIT).boxes.map(place),
  );
  expect(
    laidOut(after, UNIT).boxes.find((box) => box.key === TASKS)?.open,
  ).toBe(true);
  const sites = laidOut(after, TASKS).boxes;
  expect(sites.length).toBe(store.children(TASKS).length);
  expect(sites.every((box) => store.node(box.key)?.kind === "site")).toBe(true);
  expect(laidOut(after, TASKS).bundles).toEqual([]);
});

test("a closed box's container is dropped and a reopened one is kept", async () => {
  const store = index(snapshotOf("report-jobs"));
  const layout = rowLayout();
  const opened = await mapStage(
    store,
    focusOn(
      initialView(store),
      store,
      `${UNIT}/site:app-tasks-generate-report-callee-s-commit-0`,
    ),
    layout,
    null,
    ignore,
  );
  expect(opened.containers.has(TASKS)).toBe(true);
  const closed = await mapStage(
    store,
    initialView(store),
    layout,
    opened,
    ignore,
  );
  expect(closed.containers.has(TASKS)).toBe(false);
  const count = layout.graphs.length;
  await mapStage(
    store,
    toggle(initialView(store), TASKS),
    layout,
    opened,
    ignore,
  );
  expect(layout.graphs.length).toBe(count);
});

test("f8_failed_layout_marks_the_container", async () => {
  const store = index(snapshotOf("report-jobs"));
  const failing: Layout = async (graph) => {
    if (graph.id === UNIT) throw new Error("the layout took longer than 10 s");
    return rowLayout()(graph);
  };
  const scene = await mapStage(
    store,
    initialView(store),
    failing,
    null,
    ignore,
  );
  expect(scene.containers.get(UNIT)).toEqual({
    key: UNIT,
    failed: "the layout took longer than 10 s",
    boxes: 51,
  });
  const again = await mapStage(
    store,
    initialView(store),
    rowLayout(),
    scene,
    ignore,
  );
  expect(again.containers.get(UNIT)).toEqual(scene.containers.get(UNIT));
});

/** The unit's container when the layout's answer is changed by `change`. */
async function unitAfter(change: (laid: ElkNode) => ElkNode) {
  const store = index(snapshotOf("report-jobs"));
  const row = rowLayout();
  const layout: Layout = async (graph) => {
    const laid = await row(graph);
    return graph.id === UNIT ? change(laid) : laid;
  };
  return (
    await mapStage(store, initialView(store), layout, null, ignore)
  ).containers.get(UNIT);
}

test("a box ELK leaves without a size fails its container", async () => {
  const unit = await unitAfter((laid) => ({
    ...laid,
    children: (laid.children ?? []).map((child, at) =>
      at === 0 ? { id: child.id, x: 0, y: 0 } : child,
    ),
  }));
  expect(unit).toEqual({
    key: UNIT,
    failed: "ELK left reports/unit:reports#file:pyproject.toml without a size",
    boxes: 51,
  });
});

test("a bundle ELK leaves unrouted fails its container", async () => {
  const noSection = await unitAfter((laid) => ({
    ...laid,
    edges: (laid.edges ?? []).map(({ sections: _, ...edge }) => edge),
  }));
  expect(noSection).toMatchObject({
    key: UNIT,
    failed: expect.stringMatching(/^ELK left the bundle .* unrouted$/),
  });
  const noEdges = await unitAfter(({ edges: _, ...laid }) => laid);
  expect(noEdges).toMatchObject({ failed: expect.stringMatching(/unrouted$/) });
});

test("a container ELK gives no children is empty", async () => {
  const unit = await unitAfter(({ children: _, edges: __, ...laid }) => laid);
  expect(unit).toMatchObject({ failed: expect.stringMatching(/unrouted$/) });
  const store = index({
    root: "s",
    nodes: [
      {
        key: "s",
        parent: null,
        kind: "system",
        label: "s",
        derived: true,
        fields: [],
        diagnostics: [],
      },
    ],
    edges: [],
    sources: [],
  });
  const empty = await mapStage(
    store,
    initialView(store),
    async ({ children: _, ...graph }) => ({ ...graph, width: 48, height: 48 }),
    null,
    ignore,
  );
  expect(empty.containers.get("s")).toEqual({
    key: "s",
    width: 48,
    height: 48,
    boxes: [],
    ports: [],
    bundles: [],
  });
});

test("a layout that rejects with no Error still names the failure", async () => {
  const store = index(snapshotOf("report-jobs"));
  const scene = await mapStage(
    store,
    initialView(store),
    () => Promise.reject("worker gone"),
    null,
    ignore,
  );
  expect(scene.containers.get("reports")).toEqual({
    key: "reports",
    failed: "worker gone",
    boxes: 1,
  });
});

test("a box's size depends on the model, never on the view", async () => {
  const store = index(snapshotOf("report-jobs"));
  const layout = rowLayout();
  await mapStage(store, initialView(store), layout, null, ignore);
  const sizes = (graph: ElkNode | undefined) =>
    (graph?.children ?? []).map((child) => [
      child.id,
      child.width,
      child.height,
    ]);
  const first = sizes(layout.graphs.find((graph) => graph.id === UNIT));
  await mapStage(
    store,
    toggle(initialView(store), TASKS),
    layout,
    null,
    ignore,
  );
  const second = sizes(
    layout.graphs.filter((graph) => graph.id === UNIT).at(-1),
  );
  expect(second).toEqual(first);
  const file = first.find(([key]) => key === TASKS);
  const pin = first.find(([key]) => key === `${UNIT}/pin:amqp`);
  expect(Number(file?.[2])).toBeGreaterThan(Number(pin?.[2]));
});

/** A generated model: a tree of nodes, with edges between unrelated nodes. */
const models = fc
  .array(fc.nat(), { minLength: 1, maxLength: 24 })
  .chain((parents) => {
    const keys = ["s", ...parents.map((_, at) => `s/n${at}`)];
    const parentOf = (at: number) => keys[(parents[at] ?? 0) % (at + 1)] ?? "s";
    return fc.record({
      parents: fc.constant(parents.map((_, at) => parentOf(at))),
      problems: fc.array(fc.integer({ min: 0, max: 3 }), {
        minLength: parents.length,
        maxLength: parents.length,
      }),
      edges: fc.array(
        fc.tuple(fc.constantFrom(...keys), fc.constantFrom(...keys)),
        {
          maxLength: 30,
        },
      ),
      open: fc.subarray(keys),
    });
  })
  .map(({ parents, problems, edges, open }) => {
    const nodes: Node[] = [
      {
        key: "s",
        parent: null,
        kind: "system",
        label: "s",
        derived: true,
        fields: [],
        diagnostics: [],
      },
    ];
    parents.forEach((parent, at) => {
      const diagnostic = {
        code: "syntax-error",
        severity: "warning" as const,
        message: "m",
      };
      const kind = problems[at] ?? 0;
      nodes.push({
        key: `s/n${at}`,
        parent,
        kind: "site",
        label: `n${at}`,
        derived: false,
        fields: [],
        diagnostics: kind === 1 ? [diagnostic] : [],
        ...(kind === 2 ? { unresolved: "no_type" } : {}),
        ...(kind === 3
          ? {
              anchor: {
                path: "a.py",
                lines: [1, 1],
                quote: "q",
                status: { state: "broken" },
              },
            }
          : {}),
      });
    });
    const store0 = index({ root: "s", nodes, edges: [], sources: [] });
    const related = (a: Key, b: Key) =>
      a === b ||
      store0.ancestors(a).includes(b) ||
      store0.ancestors(b).includes(a);
    const snapshot: Snapshot = {
      root: "s",
      nodes: [...nodes].sort((a, b) => (a.key < b.key ? -1 : 1)),
      edges: edges
        .filter(([from, to]) => !related(from, to))
        .map(([from, to]) => ({ from, to })),
      sources: [],
    };
    const store = index(snapshot);
    const view: ViewState = { focus: "s", open: new Set(open), trace: null };
    return { store, view };
  });

/** The containers shown: the root's, and those of open boxes in them. */
function shown(
  scene: PlacedScene,
): Map<Key, Extract<Container, { boxes: Box[] }>> {
  const result = new Map<Key, Extract<Container, { boxes: Box[] }>>();
  const walk = (key: Key) => {
    const container = scene.containers.get(key);
    if (container === undefined || "failed" in container) return;
    result.set(key, container);
    for (const box of container.boxes) if (box.open) walk(box.key);
  };
  walk(scene.root);
  return result;
}

async function sceneOf(store: Store, view: ViewState) {
  return mapStage(store, view, rowLayout(), null, ignore);
}

test("f9_folding_keeps_bundles_between_visible_boxes", async () => {
  await fc.assert(
    fc.asyncProperty(models, async ({ store, view }) => {
      for (const container of shown(await sceneOf(store, view)).values()) {
        const boxes = new Set(container.boxes.map((box) => box.key));
        for (const bundle of container.bundles) {
          expect(
            boxes.has(bundle.from) &&
              boxes.has(bundle.to) &&
              bundle.from !== bundle.to,
          ).toBe(true);
          expect(bundle.count).toBeGreaterThan(0);
        }
      }
    }),
  );
});

test("f9_folding_keeps_counts", async () => {
  await fc.assert(
    fc.asyncProperty(models, async ({ store, view }) => {
      const containers = shown(await sceneOf(store, view));
      const drawn = [...containers.values()].reduce(
        (sum, container) =>
          sum + container.bundles.reduce((n, bundle) => n + bundle.count, 0),
        0,
      );
      const closed = [...containers.values()].flatMap((container) =>
        container.boxes.filter((box) => !box.open).map((box) => box.key),
      );
      const under = (key: Key, box: Key) =>
        key === box || store.ancestors(key).includes(box);
      const hidden = store
        .out(store.root)
        .filter((edge) =>
          closed.some((box) => under(edge.from, box) && under(edge.to, box)),
        );
      expect(drawn + hidden.length).toBe(store.out(store.root).length);
    }),
  );
});

test("f9_folding_keeps_problems_visible", async () => {
  await fc.assert(
    fc.asyncProperty(models, async ({ store, view }) => {
      for (const container of shown(await sceneOf(store, view)).values()) {
        for (const box of container.boxes) {
          expect(box.problems).toBe(store.problems(box.key));
        }
      }
    }),
  );
});
