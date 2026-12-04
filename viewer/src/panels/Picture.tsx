import { useEffect, useRef, useState } from "react";
import { drawList } from "../render/drawlist.js";
import { hit, locate } from "../render/hit.js";
import { type Mounted, mount } from "../render/mount.js";
import { defaultSkin } from "../skin/default.js";
import type { PlacedScene } from "../stage/scene.js";
import type { Key, Store } from "../state/store.js";
import type { ViewState } from "../state/view.js";

type Props = {
  scene: PlacedScene | null;
  store: Store;
  view: ViewState;
  related: ReadonlySet<Key> | null;
  onPick: (key: Key) => void;
};

/** The model as a picture: drawn on a canvas, a click picks the box under it. */
export function Picture({ scene, store, view, related, onPick }: Props) {
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null);
  const [drawing, setDrawing] = useState<Mounted | null>(null);
  const [unsupported, setUnsupported] = useState<string | null>(null);

  useEffect(() => {
    if (canvas === null) return;
    let live = true;
    let made: Mounted | null = null;
    mount(canvas, defaultSkin).then((result) => {
      if ("unsupported" in result) {
        if (live) setUnsupported(result.unsupported);
        return;
      }
      made = result;
      if (live) setDrawing(result);
      else result.destroy();
    });
    return () => {
      live = false;
      made?.destroy();
    };
  }, [canvas]);

  useEffect(() => {
    if (drawing === null || scene === null) return;
    drawing.draw(drawList(scene, store, view, related));
    // For profiles and `mise run viewer:bench`: when each picture is drawn.
    performance.mark("picture-drawn");
  }, [drawing, scene, store, view, related]);

  // Apart from drawing: a parent passes a new handler on every render.
  useEffect(() => {
    if (drawing === null || scene === null) return;
    drawing.onPick((point) => {
      const key = hit(scene, point);
      if (key !== null) onPick(key);
    });
  }, [drawing, scene, onPick]);

  // A new focus is brought into view once its box is laid out; the system,
  // which has no box, brings the whole scene.
  const centered = useRef<Key | null>(null);
  useEffect(() => {
    if (drawing === null || scene === null || centered.current === view.focus)
      return;
    const area =
      view.focus === scene.root ? whole(scene) : locate(scene, view.focus);
    if (area === null) return;
    centered.current = view.focus;
    drawing.bringIntoView(area);
  }, [drawing, scene, view.focus]);

  return (
    <div className="picture">
      {unsupported === null ? (
        <canvas ref={setCanvas} aria-label="Picture of the model" />
      ) : (
        <p role="status" className="picture-unsupported">
          {unsupported}
        </p>
      )}
    </div>
  );
}

/** The root container's extent; nothing when its layout failed. */
function whole(scene: PlacedScene) {
  const root = scene.containers.get(scene.root);
  if (root === undefined || "failed" in root) return null;
  return { x: 0, y: 0, width: root.width, height: root.height };
}
