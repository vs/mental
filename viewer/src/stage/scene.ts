import type { ElkNode } from "elkjs/lib/elk-api.js";
import type { Key, Store } from "../state/store.js";
import type { ViewState } from "../state/view.js";

/**
 * The placed scene: what a stage gives the renderer. It holds positions and
 * sizes and no model: a renderer draws it without knowing what a node is.
 * Every container has coordinates of its own; an open box shows its node's
 * container scaled to fit inside it.
 */
export type Point = { x: number; y: number };

export type Box = {
  key: Key;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Its own container is drawn inside it. */
  open: boolean;
  /** Unresolved sites, anchors that are not exact and diagnostics under it. */
  problems: number;
};

export type Port = {
  id: string;
  box: Key;
  x: number;
  y: number;
  side: "north" | "east" | "south" | "west";
};

/** Edges between two boxes of one container, drawn as one bundle. */
export type Bundle = {
  id: string;
  from: Key;
  to: Key;
  fromPort?: string;
  toPort?: string;
  count: number;
  /** From the first box to the second; never empty. */
  points: [Point, ...Point[]];
};

export type Container =
  | {
      key: Key;
      width: number;
      height: number;
      boxes: Box[];
      ports: Port[];
      bundles: Bundle[];
    }
  | { key: Key; failed: string; boxes: number };

export type PlacedScene = {
  root: Key;
  containers: ReadonlyMap<Key, Container>;
};

/** Lays out one container's graph, as ELK does. */
export type Layout = (graph: ElkNode) => Promise<ElkNode>;

/**
 * A stage provider: turns a model and a view into a placed scene. It may
 * reuse what `placed`, made from the same store, already holds. It hands
 * `show` the scene so far each time a part of it is placed, the whole scene
 * last, and resolves to the whole scene.
 */
export type Stage = (
  store: Store,
  view: ViewState,
  layout: Layout,
  placed: PlacedScene | null,
  show: (scene: PlacedScene) => void,
) => Promise<PlacedScene>;
