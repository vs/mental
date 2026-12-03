import type { Node } from "../contract/snapshot.js";
import type { StyleName } from "../skin/skin.js";
import type { Box, Container, PlacedScene, Point } from "../stage/scene.js";
import type { Key, Store } from "../state/store.js";
import type { ViewState } from "../state/view.js";

/**
 * What to draw, in each container's own coordinates, by style name only: a
 * draw list holds no colour and no font, so any skin can paint it. A
 * `frame` places a container in its parent, at a scale.
 */
export type DrawItem =
  | {
      kind: "frame";
      container: Key;
      parent: Key;
      x: number;
      y: number;
      scale: number;
    }
  | {
      kind: "rect";
      container: Key;
      key: Key;
      x: number;
      y: number;
      width: number;
      height: number;
      style: StyleName;
    }
  | {
      kind: "line";
      container: Key;
      id: string;
      points: Point[];
      style: StyleName;
    }
  | {
      kind: "text";
      container: Key;
      x: number;
      y: number;
      text: string;
      style: StyleName;
    };

/** Where a container sits in its parent's coordinates. */
export type Frame = { parent: Key; x: number; y: number; scale: number };

/** Room at the top of an open box for its label. */
const HEADER = 22;
/** Room around an open box's container. */
const INSET = 4;
/** About how wide one character of a label is, to cut long labels. */
const CHAR = 7;

/**
 * The frame of every shown container but the root's: the container of an
 * open box, scaled down to fit under the box's label, never up.
 */
export function frames(scene: PlacedScene): Map<Key, Frame> {
  const result = new Map<Key, Frame>();
  const walk = (key: Key) => {
    const container = scene.containers.get(key);
    if (container === undefined || "failed" in container) return;
    for (const box of container.boxes) {
      const inner = scene.containers.get(box.key);
      if (!box.open || inner === undefined || "failed" in inner) continue;
      const scale = Math.min(
        1,
        (box.width - 2 * INSET) / inner.width,
        (box.height - HEADER - INSET) / inner.height,
      );
      result.set(box.key, {
        parent: key,
        x: box.x + (box.width - inner.width * scale) / 2,
        y: box.y + HEADER,
        scale,
      });
      walk(box.key);
    }
  };
  walk(scene.root);
  return result;
}

/**
 * The draw list of a scene: each container's bundles, then its boxes with
 * their labels, ports and problem markers, then the containers of its open
 * boxes. With `related`, what lies outside it is dimmed.
 */
export function drawList(
  scene: PlacedScene,
  store: Store,
  view: ViewState,
  related: ReadonlySet<Key> | null,
): DrawItem[] {
  const placedFrames = frames(scene);
  const items: DrawItem[] = [];
  const focusPath = new Set([view.focus, ...store.ancestors(view.focus)]);
  const dimmed = (key: Key) => related !== null && !related.has(key);
  const walk = (key: Key) => {
    const container = scene.containers.get(key);
    if (container === undefined || "failed" in container) return;
    for (const bundle of container.bundles) {
      const style: StyleName =
        dimmed(bundle.from) || dimmed(bundle.to)
          ? "dimmed"
          : focusPath.has(bundle.from) || focusPath.has(bundle.to)
            ? "bundle-focus"
            : "bundle";
      items.push({
        kind: "line",
        container: key,
        id: bundle.id,
        points: bundle.points,
        style,
      });
      const [start] = bundle.points;
      if (bundle.count > 1) {
        items.push({
          kind: "text",
          container: key,
          x: start.x + 4,
          y: start.y - 14,
          text: `${bundle.count}`,
          style,
        });
      }
    }
    for (const box of container.boxes) {
      items.push(
        ...boxItems(
          key,
          box,
          store.node(box.key),
          view,
          dimmed(box.key),
          scene,
        ),
      );
    }
    for (const port of container.ports) {
      items.push({
        kind: "rect",
        container: key,
        key: port.box,
        x: port.x - 3,
        y: port.y - 3,
        width: 6,
        height: 6,
        style: "port",
      });
    }
    for (const box of container.boxes) {
      const frame = placedFrames.get(box.key);
      if (frame === undefined) continue;
      items.push({ kind: "frame", container: box.key, ...frame });
      walk(box.key);
    }
  };
  walk(scene.root);
  return items;
}

/**
 * One box: its rect and label, a marker when it is closed over problems, and
 * when it is open, a note while its container is laid out or after that failed.
 */
function boxItems(
  container: Key,
  box: Box,
  node: Node | undefined,
  view: ViewState,
  dimmed: boolean,
  scene: PlacedScene,
): DrawItem[] {
  const style = boxStyle(box, node, view, dimmed);
  const label = cut(node?.label ?? box.key, box.width - 16);
  const items: DrawItem[] = [
    {
      kind: "rect",
      container,
      key: box.key,
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      style,
    },
    { kind: "text", container, x: box.x + 8, y: box.y + 8, text: label, style },
  ];
  if (!box.open && box.problems > 0) {
    const text = `${box.problems}`;
    const width = 12 + text.length * CHAR;
    const x = box.x + box.width - width / 2;
    items.push(
      {
        kind: "rect",
        container,
        key: box.key,
        x,
        y: box.y - 8,
        width,
        height: 16,
        style: "problem",
      },
      {
        kind: "text",
        container,
        x: x + 6,
        y: box.y - 6,
        text,
        style: "problem",
      },
    );
  }
  const inner = scene.containers.get(box.key);
  if (box.open && (inner === undefined || "failed" in inner)) {
    const note = inner === undefined ? "laying out…" : failedNote(inner);
    items.push({
      kind: "text",
      container,
      x: box.x + 8,
      y: box.y + HEADER + 4,
      text: cut(note, box.width - 16),
      style: inner === undefined ? "derived" : "problem",
    });
  }
  return items;
}

function failedNote(container: Extract<Container, { failed: string }>): string {
  return `${container.boxes} boxes could not be laid out: ${container.failed}`;
}

/** The style of a box: focus first, then dimmed, then an anchor that is off, then what the node is. */
function boxStyle(
  box: Box,
  node: Node | undefined,
  view: ViewState,
  dimmed: boolean,
): StyleName {
  if (box.key === view.focus) return "focus";
  if (dimmed) return "dimmed";
  const state = node?.anchor?.status.state;
  if (state === "broken" || state === "moved") return state;
  if (node === undefined || node.derived) return "derived";
  return node.kind;
}

/** `text` cut to about `width` pixels, with an ellipsis. */
function cut(text: string, width: number): string {
  const most = Math.max(1, Math.floor(width / CHAR));
  return text.length <= most ? text : `${text.slice(0, most - 1)}…`;
}
