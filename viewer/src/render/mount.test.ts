// @vitest-environment jsdom
import { Container } from "pixi.js";
import { beforeEach, expect, test, vi } from "vitest";
import { defaultSkin } from "../skin/default.js";
import type { DrawItem } from "./drawlist.js";
import { type Mounted, mount } from "./mount.js";

/** PixiJS's Application needs a GPU; this one records what it is asked. */
const app = vi.hoisted(() => ({
  fail: null as Error | null,
  options: [] as unknown[],
  stages: [] as { children: unknown[] }[],
  destroyed: 0,
}));

vi.mock("pixi.js", async (original) => {
  const pixi = await original<typeof import("pixi.js")>();
  class Application {
    stage = new pixi.Container();
    constructor() {
      app.stages.push(this.stage);
    }
    async init(options: unknown) {
      app.options.push(options);
      if (app.fail !== null) throw app.fail;
    }
    destroy() {
      app.destroyed += 1;
    }
  }
  return { ...pixi, Application };
});

beforeEach(() => {
  app.fail = null;
  app.options.length = 0;
  app.stages.length = 0;
  app.destroyed = 0;
});

function withParent(): HTMLCanvasElement {
  const parent = document.createElement("div");
  const canvas = document.createElement("canvas");
  parent.append(canvas);
  return canvas;
}

async function mounted(canvas = withParent()) {
  const view = await mount(canvas, defaultSkin);
  if ("unsupported" in view) throw new Error(view.unsupported);
  const picked: { x: number; y: number }[] = [];
  view.onPick((point) => picked.push(point));
  const click = (x: number, y: number) => {
    pointer(canvas, "pointerdown", x, y);
    pointer(canvas, "pointerup", x, y);
    return picked.at(-1);
  };
  const wheel = (deltaY: number, x = 0, y = 0) => {
    const event = new WheelEvent("wheel", {
      deltaY,
      clientX: x,
      clientY: y,
      cancelable: true,
    });
    canvas.dispatchEvent(event);
    return event;
  };
  return { view, canvas, picked, click, wheel };
}

function pointer(
  canvas: HTMLCanvasElement,
  type: string,
  x: number,
  y: number,
) {
  canvas.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y }));
}

/** The container mount draws into: the stage's one child. */
function world(): Container {
  const [first] = app.stages.at(-1)?.children ?? [];
  if (!(first instanceof Container))
    throw new Error("the stage holds the world");
  return first;
}

const items: DrawItem[] = [
  {
    kind: "rect",
    container: "s",
    key: "s/a",
    x: 0,
    y: 0,
    width: 100,
    height: 40,
    style: "site",
  },
];

test("mount draws with WebGPU first, on the skin's background, sized to its parent", async () => {
  const { canvas } = await mounted();
  expect(app.options[0]).toMatchObject({
    canvas,
    preference: "webgpu",
    background: "#fdfcfa",
    resizeTo: canvas.parentElement,
  });
  const loose = document.createElement("canvas");
  await mounted(loose);
  expect(app.options[1]).toMatchObject({ resizeTo: loose });
});

test("a browser with neither WebGPU nor WebGL2 is told so", async () => {
  app.fail = new Error("WebGL unsupported");
  expect(await mount(withParent(), defaultSkin)).toEqual({
    unsupported:
      "this browser draws with neither WebGPU nor WebGL2 (Error: WebGL unsupported); the panels still show the model",
  });
});

test("draw replaces what was drawn", async () => {
  const { view } = await mounted();
  view.draw(items);
  const first = world().children[0];
  view.draw([...items, ...items]);
  expect(world().children).toHaveLength(1);
  expect(first?.destroyed).toBe(true);
  expect(world().children[0]?.children[0]?.children).toHaveLength(2);
});

test("a click picks the scene point under it; a drag pans and picks nothing", async () => {
  const { canvas, picked, click } = await mounted();
  pointer(canvas, "pointerdown", 30, 40);
  pointer(canvas, "pointerup", 33, 41);
  expect(picked).toEqual([{ x: 33, y: 41 }]);
  pointer(canvas, "pointerdown", 30, 40);
  pointer(canvas, "pointermove", 80, 90);
  pointer(canvas, "pointerup", 80, 90);
  expect(picked).toHaveLength(1);
  expect(click(100, 100)).toEqual({ x: 50, y: 50 });
  pointer(canvas, "pointermove", 0, 0);
  pointer(canvas, "pointerup", 0, 0);
  expect(picked).toHaveLength(2);
});

test("the wheel zooms about the pointer", async () => {
  const { click, wheel } = await mounted();
  const event = wheel(-500 * Math.log(2), 100, 100);
  expect(event.defaultPrevented).toBe(true);
  expect(click(100, 100)?.x).toBeCloseTo(100);
  expect(click(200, 100)?.x).toBeCloseTo(150);
});

test("zooming stops at its limits", async () => {
  const { click, wheel } = await mounted();
  for (let i = 0; i < 40; i++) wheel(-1000);
  const closest = click(80, 0)?.x;
  wheel(-1000);
  expect(click(80, 0)?.x).toBe(closest);
  expect(closest).toBeCloseTo(10);
  for (let i = 0; i < 80; i++) wheel(1000);
  const farthest = click(1, 0)?.x;
  wheel(1000);
  expect(click(1, 0)?.x).toBe(farthest);
  expect(farthest).toBeCloseTo(20);
});

test("destroy stops listening and lets the application go", async () => {
  const { view, picked, click } = await mounted();
  view.destroy();
  click(1, 1);
  expect(picked).toEqual([]);
  expect(app.destroyed).toBe(1);
});

test("a click before anyone listens picks nothing", async () => {
  const canvas = withParent();
  const view = await mount(canvas, defaultSkin);
  if ("unsupported" in view) throw new Error(view.unsupported);
  pointer(canvas, "pointerdown", 1, 1);
  pointer(canvas, "pointerup", 1, 1);
  const picked: unknown[] = [];
  view.onPick((point) => picked.push(point));
  expect(picked).toEqual([]);
});

test("a view mounted twice keeps its own state", async () => {
  const first: Mounted = (await mounted()).view;
  const second = await mounted();
  first.destroy();
  expect(second.click(5, 5)).toEqual({ x: 5, y: 5 });
});

test("bringIntoView brings a scene rectangle to the middle, at the zoom it has", async () => {
  const canvas = withParent();
  Object.defineProperty(canvas, "clientWidth", { value: 400 });
  Object.defineProperty(canvas, "clientHeight", { value: 200 });
  const { view, click, wheel } = await mounted(canvas);
  wheel(-500 * Math.log(2));
  view.bringIntoView({ x: 100, y: 50, width: 20, height: 10 });
  expect(click(200, 100)?.x).toBeCloseTo(110);
  expect(click(200, 100)?.y).toBeCloseTo(55);
  // Still zoomed in by two: 100 screen pixels are 50 scene units.
  expect((click(300, 100)?.x ?? 0) - (click(200, 100)?.x ?? 0)).toBeCloseTo(50);
});

test("bringIntoView zooms out just enough for what does not fit, down to the floor", async () => {
  const canvas = withParent();
  Object.defineProperty(canvas, "clientWidth", { value: 400 });
  Object.defineProperty(canvas, "clientHeight", { value: 200 });
  const { view, click } = await mounted(canvas);
  view.bringIntoView({ x: 0, y: 0, width: 1800, height: 90 });
  expect(click(200, 100)?.x).toBeCloseTo(900);
  expect((click(300, 100)?.x ?? 0) - (click(200, 100)?.x ?? 0)).toBeCloseTo(
    500,
  );
  view.bringIntoView({ x: 0, y: 0, width: 10_000_000, height: 10 });
  expect((click(201, 100)?.x ?? 0) - (click(200, 100)?.x ?? 0)).toBeCloseTo(
    1 / 0.05,
  );
});
