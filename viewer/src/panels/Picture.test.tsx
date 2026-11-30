// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { DrawItem } from "../render/drawlist.js";
import type { Mounted } from "../render/mount.js";
import type { PlacedScene, Point } from "../stage/scene.js";
import { index } from "../state/store.js";
import type { ViewState } from "../state/view.js";
import { Picture } from "./Picture.js";

/** mount needs a GPU; this one records what the picture asks of it. */
const canvas = vi.hoisted(() => ({
  answer: null as null | { unsupported: string },
  hold: false,
  release: () => {},
  drawn: [] as DrawItem[][],
  centered: [] as unknown[],
  pick: (_point: Point) => {},
  destroyed: 0,
}));

vi.mock("../render/mount.js", () => ({
  mount: async (): Promise<Mounted | { unsupported: string }> => {
    if (canvas.hold)
      await new Promise<void>((resolve) => (canvas.release = resolve));
    if (canvas.answer !== null) return canvas.answer;
    return {
      draw: (items) => canvas.drawn.push([...items]),
      onPick: (pick) => (canvas.pick = pick),
      bringIntoView: (area) => canvas.centered.push(area),
      destroy: () => (canvas.destroyed += 1),
    };
  },
}));

beforeEach(() => {
  canvas.answer = null;
  canvas.hold = false;
  canvas.drawn.length = 0;
  canvas.centered.length = 0;
  canvas.destroyed = 0;
});
afterEach(cleanup);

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
    {
      key: "s/a",
      parent: "s",
      kind: "site",
      label: "a",
      derived: false,
      fields: [],
      diagnostics: [],
    },
  ],
  edges: [],
  sources: [],
});
const scene: PlacedScene = {
  root: "s",
  containers: new Map([
    [
      "s",
      {
        key: "s",
        width: 300,
        height: 100,
        boxes: [
          {
            key: "s/a",
            x: 10,
            y: 10,
            width: 100,
            height: 40,
            open: false,
            problems: 0,
          },
        ],
        ports: [],
        bundles: [],
      },
    ],
  ]),
};
const view = (focus: string): ViewState => ({
  focus,
  open: new Set(["s"]),
  trace: null,
});

test("the picture draws the scene, centres a new focus once, and picks what is clicked", async () => {
  const onPick = vi.fn();
  const { rerender } = render(
    <Picture
      scene={null}
      store={store}
      view={view("s")}
      related={null}
      onPick={onPick}
    />,
  );
  await act(async () => {});
  expect(canvas.drawn).toEqual([]);
  rerender(
    <Picture
      scene={scene}
      store={store}
      view={view("s/a")}
      related={null}
      onPick={onPick}
    />,
  );
  await act(async () => {});
  expect(
    canvas.drawn.at(-1)?.find((item) => item.kind === "rect"),
  ).toMatchObject({ key: "s/a", style: "focus" });
  expect(canvas.centered).toEqual([{ x: 10, y: 10, width: 100, height: 40 }]);
  rerender(
    <Picture
      scene={scene}
      store={store}
      view={{ ...view("s/a"), open: new Set() }}
      related={null}
      onPick={onPick}
    />,
  );
  await act(async () => {});
  expect(canvas.centered).toHaveLength(1);
  rerender(
    <Picture
      scene={scene}
      store={store}
      view={view("s")}
      related={null}
      onPick={onPick}
    />,
  );
  await act(async () => {});
  expect(canvas.centered).toEqual([
    { x: 10, y: 10, width: 100, height: 40 },
    { x: 0, y: 0, width: 300, height: 100 },
  ]);
  canvas.pick({ x: 20, y: 20 });
  expect(onPick).toHaveBeenCalledWith("s/a");
  canvas.pick({ x: 200, y: 90 });
  expect(onPick).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText("Picture of the model").tagName).toBe("CANVAS");
});

test("a new pick handler alone does not redraw, and picks reach the newest", async () => {
  const first = vi.fn();
  const latest = vi.fn();
  const props = {
    scene,
    store,
    view: view("s"),
    related: null,
  } as const;
  const { rerender } = render(<Picture {...props} onPick={first} />);
  await act(async () => {});
  const drawn = canvas.drawn.length;
  rerender(<Picture {...props} onPick={latest} />);
  await act(async () => {});
  expect(canvas.drawn).toHaveLength(drawn);
  canvas.pick({ x: 20, y: 20 });
  expect(first).not.toHaveBeenCalled();
  expect(latest).toHaveBeenCalledWith("s/a");
});

test("each drawn picture leaves a mark for profiles and the bench", async () => {
  performance.clearMarks("picture-drawn");
  render(
    <Picture
      scene={null}
      store={store}
      view={view("s")}
      related={null}
      onPick={() => {}}
    />,
  );
  await act(async () => {});
  expect(performance.getEntriesByName("picture-drawn")).toHaveLength(0);
  cleanup();
  render(
    <Picture
      scene={scene}
      store={store}
      view={view("s")}
      related={null}
      onPick={() => {}}
    />,
  );
  await act(async () => {});
  expect(performance.getEntriesByName("picture-drawn")).toHaveLength(
    canvas.drawn.length,
  );
  expect(canvas.drawn.length).toBeGreaterThan(0);
});

test("a system whose layout failed brings nothing into view", async () => {
  const failed: PlacedScene = {
    root: "s",
    containers: new Map([["s", { key: "s", failed: "x", boxes: 1 }]]),
  };
  render(
    <Picture
      scene={failed}
      store={store}
      view={view("s")}
      related={null}
      onPick={() => {}}
    />,
  );
  await act(async () => {});
  expect(canvas.centered).toEqual([]);
});

test("picture_says_when_unsupported", async () => {
  canvas.answer = {
    unsupported: "this browser draws with neither WebGPU nor WebGL2",
  };
  render(
    <Picture
      scene={scene}
      store={store}
      view={view("s")}
      related={null}
      onPick={() => {}}
    />,
  );
  await act(async () => {});
  expect(screen.getByRole("status").textContent).toBe(
    "this browser draws with neither WebGPU nor WebGL2",
  );
  expect(screen.queryByLabelText("Picture of the model")).toBeNull();
});

test("a picture gone before its canvas is ready lets the canvas go", async () => {
  canvas.hold = true;
  const { unmount } = render(
    <Picture
      scene={scene}
      store={store}
      view={view("s")}
      related={null}
      onPick={() => {}}
    />,
  );
  await act(async () => {});
  unmount();
  await act(async () => canvas.release());
  expect(canvas.destroyed).toBe(1);
  canvas.answer = { unsupported: "no" };
  const second = render(
    <Picture
      scene={scene}
      store={store}
      view={view("s")}
      related={null}
      onPick={() => {}}
    />,
  );
  await act(async () => {});
  second.unmount();
  await act(async () => canvas.release());
  expect(canvas.destroyed).toBe(1);
});

test("a picture that goes away lets its canvas go", async () => {
  const { unmount } = render(
    <Picture
      scene={scene}
      store={store}
      view={view("s")}
      related={null}
      onPick={() => {}}
    />,
  );
  await act(async () => {});
  unmount();
  expect(canvas.destroyed).toBe(1);
});
