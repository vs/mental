import type { PlacedScene, Point } from "../stage/scene.js";
import type { Key } from "../state/store.js";
import { frames } from "./drawlist.js";

/**
 * The innermost box under `point`, in the root container's coordinates: a
 * point in an open box is looked for in its container too. `null` off every
 * box.
 */
export function hit(scene: PlacedScene, point: Point): Key | null {
  const placed = frames(scene);
  let found: Key | null = null;
  const look = (key: Key, at: Point) => {
    const container = scene.containers.get(key);
    if (container === undefined || "failed" in container) return;
    const box = container.boxes.find(
      (box) =>
        at.x >= box.x &&
        at.x <= box.x + box.width &&
        at.y >= box.y &&
        at.y <= box.y + box.height,
    );
    if (box === undefined) return;
    found = box.key;
    const frame = placed.get(box.key);
    if (frame !== undefined) {
      look(box.key, {
        x: (at.x - frame.x) / frame.scale,
        y: (at.y - frame.y) / frame.scale,
      });
    }
  };
  look(scene.root, point);
  return found;
}
