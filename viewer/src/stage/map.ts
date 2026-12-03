import type { ElkNode, ElkShape } from "elkjs/lib/elk-api.js";
import type { Node } from "../contract/snapshot.js";
import type { Key, Store } from "../state/store.js";
import type { ViewState } from "../state/view.js";
import type {
  Box,
  Container,
  Layout,
  PlacedScene,
  Point,
  Port,
  Stage,
  Bundle,
} from "./scene.js";

/** How ELK lays out one container: in layers, left to right, bundles at right angles. */
const OPTIONS = {
  "elk.algorithm": "layered",
  "elk.direction": "RIGHT",
  "elk.edgeRouting": "ORTHOGONAL",
  "elk.padding": "[top=24,left=24,bottom=24,right=24]",
  "elk.spacing.nodeNode": "24",
  "elk.layered.spacing.nodeNodeBetweenLayers": "48",
};

/** Set on each box, which is where ELK reads it: a port keeps the side it names. */
const BOX_OPTIONS = { "elk.portConstraints": "FIXED_SIDE" };

/** The edges drawn as one bundle, by the bundle's id. */
type Bundles = ReadonlyMap<string, { from: Key; to: Key; count: number }>;

/**
 * The map stage: each shown container is laid out once, on its own, with
 * its children as boxes and the edges between them as bundles. A box's size
 * depends on the model alone, and an open box shows its container scaled to
 * fit it, so opening a box moves nothing else. Each container is shown as
 * its layout arrives, so a large one holds up no other.
 */
export const mapStage: Stage = async (store, view, layout, placed, show) => {
  const keys = shown(store, view);
  const done = new Map<Key, Container>();
  const scene = (): PlacedScene => ({
    root: store.root,
    containers: new Map(
      keys.flatMap((key): [Key, Container][] => {
        const container = done.get(key);
        return container === undefined ? [] : [[key, container]];
      }),
    ),
  });
  await Promise.all(
    keys.map(async (key) => {
      const kept = placed?.containers.get(key);
      const base = kept ?? (await place(store, key, layout));
      done.set(key, withView(base, store, view));
      show(scene());
    }),
  );
  return scene();
};

/** The containers shown: the root's, and those of open boxes in them. */
function shown(store: Store, view: ViewState): Key[] {
  const keys: Key[] = [];
  const walk = (key: Key) => {
    keys.push(key);
    for (const child of store.children(key)) {
      if (opens(store, view, child.key)) walk(child.key);
    }
  };
  walk(store.root);
  return keys;
}

/** A box is open when the view opens it and it has something inside. */
function opens(store: Store, view: ViewState, key: Key): boolean {
  return view.open.has(key) && store.children(key).length > 0;
}

/** The container of `key`, laid out; a layout that fails marks it so. */
async function place(
  store: Store,
  key: Key,
  layout: Layout,
): Promise<Container> {
  const children = store.children(key);
  const bundles = bundlesOf(store, key);
  const graph: ElkNode = {
    id: key,
    layoutOptions: OPTIONS,
    children: children.map((child) => ({
      id: child.key,
      layoutOptions: BOX_OPTIONS,
      ...size(store, child),
    })),
    edges: [...bundles].map(([id, bundle]) => ({
      id,
      sources: [bundle.from],
      targets: [bundle.to],
    })),
  };
  try {
    return containerOf(key, await layout(graph), bundles, store.problems);
  } catch (error) {
    const failed = error instanceof Error ? error.message : String(error);
    return { key, failed, boxes: children.length };
  }
}

/**
 * The bundles of `key`'s container: each edge whose two ends lie under two
 * different children of `key` joins those children; the edges between one
 * pair are one bundle.
 */
function bundlesOf(store: Store, key: Key): Bundles {
  const bundles = new Map<string, { from: Key; to: Key; count: number }>();
  for (const edge of store.out(key)) {
    const from = childOn(store, key, edge.from);
    const to = childOn(store, key, edge.to);
    if (from === undefined || to === undefined || from === to) continue;
    const id = JSON.stringify([from, to]);
    const bundle = bundles.get(id);
    bundles.set(id, { from, to, count: (bundle?.count ?? 0) + 1 });
  }
  return bundles;
}

/** The child of `container` that `key` is, or lies under. */
function childOn(store: Store, container: Key, key: Key): Key | undefined {
  const chain = [key, ...store.ancestors(key)];
  const at = chain.indexOf(container);
  return at > 0 ? chain[at - 1] : undefined;
}

/** A box's size, from the model alone: its label, and room for what it holds. */
function size(store: Store, node: Node): { width: number; height: number } {
  const width = Math.min(320, Math.max(96, node.label.length * 7 + 24));
  const children = store.children(node.key);
  if (children.length === 0) return { width, height: 32 };
  // About the area its container takes once laid out: each child with
  // ELK's spacing around it, in a shape somewhat wider than tall.
  const area = children.reduce((sum, child) => {
    const inner = size(store, child);
    return sum + (inner.width + 48) * (inner.height + 24);
  }, 0);
  const side = Math.sqrt(area);
  return {
    width: Math.max(width, Math.round(side * 1.25)),
    height: Math.round(side / 1.25) + HEADER,
  };
}

/** Room at the top of an open box for its label; the renderer's frames leave the same. */
const HEADER = 22;

/**
 * The container ELK laid out, in its own coordinates. A shape or an edge
 * ELK left unplaced fails the container.
 */
export function containerOf(
  key: Key,
  laid: ElkNode,
  bundles: Bundles,
  problems: (key: Key) => number,
): Container {
  const children = laid.children ?? [];
  const boxes: Box[] = children.map((child) => ({
    key: child.id,
    ...placed(child),
    open: false,
    problems: problems(child.id),
  }));
  const ports: Port[] = children.flatMap((child) => {
    const box = placed(child);
    return (child.ports ?? []).map((port) => {
      const at = placed(port);
      const x = box.x + at.x;
      const y = box.y + at.y;
      return { id: port.id, box: child.id, x, y, side: side(box, x, y) };
    });
  });
  const portIds = new Set(ports.map((port) => port.id));
  const routes = new Map((laid.edges ?? []).map((edge) => [edge.id, edge]));
  const routed: Bundle[] = [...bundles].map(([id, bundle]) => {
    const edge = routes.get(id);
    const section = edge?.sections?.[0];
    if (edge === undefined || section === undefined) {
      throw new Error(`ELK left the bundle ${id} unrouted`);
    }
    const points: [Point, ...Point[]] = [
      section.startPoint,
      ...(section.bendPoints ?? []),
      section.endPoint,
    ];
    const fromPort = edge.sources.find((source) => portIds.has(source));
    const toPort = edge.targets.find((target) => portIds.has(target));
    return {
      id,
      ...bundle,
      ...(fromPort === undefined ? {} : { fromPort }),
      ...(toPort === undefined ? {} : { toPort }),
      points,
    };
  });
  const { width, height } = placed(laid);
  return { key, width, height, boxes, ports, bundles: routed };
}

/** A shape's place and size; ELK gives every shape both. */
function placed(shape: ElkShape & { id: string }): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  const { x = 0, y = 0, width, height } = shape;
  if (width === undefined || height === undefined) {
    throw new Error(`ELK left ${shape.id} without a size`);
  }
  return { x, y, width, height };
}

/** The side of `box` that a point on its edge lies on. */
function side(
  box: { x: number; y: number; width: number },
  x: number,
  y: number,
): Port["side"] {
  if (x === box.x) return "west";
  if (x === box.x + box.width) return "east";
  return y === box.y ? "north" : "south";
}

/** `base` with the view's open boxes marked. */
function withView(base: Container, store: Store, view: ViewState): Container {
  if ("failed" in base) return base;
  return {
    ...base,
    boxes: base.boxes.map((box) => ({
      ...box,
      open: opens(store, view, box.key),
    })),
  };
}
