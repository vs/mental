import { expect, test } from "vitest";
import type { PlacedScene } from "../stage/scene.js";
import { hit, locate } from "./hit.js";

const box = (key: string, x: number, y: number, open = false) => ({
  key,
  x,
  y,
  width: 200,
  height: 100,
  open,
  problems: 0,
});

/** s holds a (open, holding a1 and a failed a2) and b. */
const scene: PlacedScene = {
  root: "s",
  containers: new Map([
    [
      "s",
      {
        key: "s",
        width: 600,
        height: 200,
        boxes: [box("s/a", 0, 0, true), box("s/b", 300, 0)],
        ports: [],
        bundles: [],
      },
    ],
    [
      "s/a",
      {
        key: "s/a",
        width: 192,
        height: 78,
        boxes: [
          {
            key: "s/a/one",
            x: 0,
            y: 0,
            width: 50,
            height: 30,
            open: false,
            problems: 0,
          },
          {
            key: "s/a/two",
            x: 100,
            y: 0,
            width: 50,
            height: 30,
            open: true,
            problems: 0,
          },
        ],
        ports: [],
        bundles: [],
      },
    ],
    ["s/a/two", { key: "s/a/two", failed: "x", boxes: 3 }],
  ]),
};

test("hit_returns_innermost_box", () => {
  expect(hit(scene, { x: 10, y: 30 })).toBe("s/a/one");
  expect(hit(scene, { x: 110, y: 30 })).toBe("s/a/two");
  expect(hit(scene, { x: 190, y: 90 })).toBe("s/a");
  expect(hit(scene, { x: 350, y: 50 })).toBe("s/b");
});

test("hit_misses_outside", () => {
  expect(hit(scene, { x: 250, y: 50 })).toBeNull();
  expect(hit(scene, { x: -1, y: 0 })).toBeNull();
  expect(hit(scene, { x: 350, y: 101 })).toBeNull();
  expect(
    hit(
      {
        root: "s",
        containers: new Map([["s", { key: "s", failed: "x", boxes: 2 }]]),
      },
      { x: 0, y: 0 },
    ),
  ).toBeNull();
});

test("locate finds a box through the frames of open boxes", () => {
  expect(locate(scene, "s/b")).toEqual({
    x: 300,
    y: 0,
    width: 200,
    height: 100,
  });
  const scale = Math.min(1, (200 - 8) / 192, (100 - 22 - 4) / 78);
  const inner = locate(scene, "s/a/two");
  expect(inner?.x).toBeCloseTo((200 - 192 * scale) / 2 + 100 * scale);
  expect(inner?.y).toBeCloseTo(22);
  expect(inner?.width).toBeCloseTo(50 * scale);
  expect(locate(scene, "s/missing")).toBeNull();
  expect(
    locate(
      {
        root: "s",
        containers: new Map([["s", { key: "s", failed: "x", boxes: 2 }]]),
      },
      "s/a",
    ),
  ).toBeNull();
});
