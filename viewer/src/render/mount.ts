import { Application, Container } from "pixi.js";
import type { Skin } from "../skin/skin.js";
import type { Point } from "../stage/scene.js";
import type { DrawItem } from "./drawlist.js";
import { toPixi } from "./pixi.js";

/** A canvas the viewer draws on. */
export type Mounted = {
  draw(items: readonly DrawItem[]): void;
  /** Calls `pick` with the scene point under a click that did not drag. */
  onPick(pick: (point: Point) => void): void;
  /**
   * Puts this scene rectangle in the middle, zooming out just enough when it
   * does not fit; it never zooms in.
   */
  bringIntoView(area: {
    x: number;
    y: number;
    width: number;
    height: number;
  }): void;
  destroy(): void;
};

/** A pointer that moves less than this many pixels clicks rather than drags. */
const CLICK = 4;
const ZOOM_MIN = 0.05;
const ZOOM_MAX = 8;

/**
 * Draws on `canvas` with WebGPU, else WebGL, through PixiJS. Dragging pans,
 * the wheel zooms about the pointer, and a click picks.
 */
export async function mount(
  canvas: HTMLCanvasElement,
  skin: Skin,
): Promise<Mounted | { unsupported: string }> {
  const app = new Application();
  try {
    await app.init({
      canvas,
      preference: "webgpu",
      background: skin.background,
      antialias: true,
      autoDensity: true,
      resolution: globalThis.devicePixelRatio,
      resizeTo: canvas.parentElement ?? canvas,
    });
  } catch (error) {
    return {
      unsupported: `this browser draws with neither WebGPU nor WebGL2 (${String(error)}); the panels still show the model`,
    };
  }
  const world = new Container();
  app.stage.addChild(world);
  let pick: (point: Point) => void = () => {};
  let press: { x: number; y: number; worldX: number; worldY: number } | null =
    null;

  const local = (event: MouseEvent) => {
    const bounds = canvas.getBoundingClientRect();
    return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
  };
  const removers: (() => void)[] = [];
  const on = <K extends keyof HTMLElementEventMap>(
    type: K,
    listener: (event: HTMLElementEventMap[K]) => void,
  ) => {
    canvas.addEventListener(type, listener, { passive: type !== "wheel" });
    removers.push(() => canvas.removeEventListener(type, listener));
  };
  on("pointerdown", (event) => {
    const at = local(event);
    press = { ...at, worldX: world.x, worldY: world.y };
  });
  on("pointermove", (event) => {
    if (press === null) return;
    const at = local(event);
    world.position.set(
      press.worldX + at.x - press.x,
      press.worldY + at.y - press.y,
    );
  });
  on("pointerup", (event) => {
    if (press === null) return;
    const at = local(event);
    const moved = Math.hypot(at.x - press.x, at.y - press.y);
    press = null;
    if (moved < CLICK) {
      pick({
        x: (at.x - world.x) / world.scale.x,
        y: (at.y - world.y) / world.scale.y,
      });
    }
  });
  on("wheel", (event) => {
    event.preventDefault();
    const at = local(event);
    const scale = Math.min(
      ZOOM_MAX,
      Math.max(ZOOM_MIN, world.scale.x * Math.exp(-event.deltaY / 500)),
    );
    const factor = scale / world.scale.x;
    world.position.set(
      at.x - (at.x - world.x) * factor,
      at.y - (at.y - world.y) * factor,
    );
    world.scale.set(scale);
  });

  return {
    draw: (items) => {
      for (const child of world.removeChildren())
        child.destroy({ children: true });
      world.addChild(toPixi(items, skin));
    },
    bringIntoView: (area) => {
      const room = 0.9;
      const scale = Math.max(
        ZOOM_MIN,
        Math.min(
          world.scale.x,
          (canvas.clientWidth * room) / area.width,
          (canvas.clientHeight * room) / area.height,
        ),
      );
      world.scale.set(scale);
      world.position.set(
        canvas.clientWidth / 2 - (area.x + area.width / 2) * scale,
        canvas.clientHeight / 2 - (area.y + area.height / 2) * scale,
      );
    },
    onPick: (handler) => {
      pick = handler;
    },
    destroy: () => {
      for (const remove of removers) remove();
      app.destroy();
    },
  };
}
