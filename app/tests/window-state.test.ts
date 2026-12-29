import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { expect, onTestFinished, test, vi } from "vitest";
import { placeOn, WindowState, ZOOM } from "../desktop/window-state.ts";
import { REAL_SYSTEM_MS } from "./support/limits.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

const at = (x: number, y: number, width: number, height: number) => ({
  x,
  y,
  width,
  height,
});

/** Below the menu bar, as macOS gives it, with others on two of its sides. */
const laptop = at(0, 33, 1728, 1084);
const left = at(-2560, -300, 2560, 1440);
const above = at(100, -1080, 1920, 1080);
const all = [laptop, left, above];

test.each([
  ["on the only display", [laptop], at(454, 225, 820, 540)],
  ["filling a display", [laptop], laptop],
  ["at negative places", all, at(-2000, -200, 1280, 800)],
  ["across two displays", all, at(-600, 100, 1280, 800)],
  ["partly below, with its top row in reach", [laptop], at(10, 1077, 900, 700)],
  [
    "partly right, with enough of its top row",
    [laptop],
    at(1628, 90, 900, 700),
  ],
  ["partly left, with enough of its top row", [laptop], at(-800, 90, 900, 700)],
  ["at the smallest size", [laptop], at(10, 40, 400, 300)],
])("a window %s stays", (_, displays, saved) => {
  expect(placeOn(displays, saved)).toEqual(saved);
});

test.each([
  [
    "whose display is gone, onto the nearest",
    [laptop, above],
    at(-2000, 100, 1280, 800),
    at(0, 100, 1280, 800),
  ],
  [
    "whose display above is gone",
    [laptop, left],
    at(700, -900, 900, 700),
    at(700, 33, 900, 700),
  ],
  [
    "beside two displays above one another, onto the nearer",
    [laptop, at(0, -1100, 1728, 1084)],
    at(3000, -1000, 900, 700),
    at(828, -1000, 900, 700),
  ],
  [
    "whose top row is under the menu bar",
    [laptop],
    at(10, 32, 900, 700),
    at(10, 33, 900, 700),
  ],
  [
    "whose top row is a pixel too low",
    [laptop],
    at(10, 1078, 900, 700),
    at(10, 417, 900, 700),
  ],
  [
    "that shows a pixel too little on the right",
    [laptop],
    at(1629, 90, 900, 700),
    at(828, 90, 900, 700),
  ],
  [
    "that shows a pixel too little on the left",
    [laptop],
    at(-801, 90, 900, 700),
    at(0, 90, 900, 700),
  ],
  [
    "wider than every display",
    [laptop],
    at(10, 40, 1729, 700),
    at(0, 40, 1728, 700),
  ],
  [
    "higher than every display",
    [laptop],
    at(10, 40, 900, 1085),
    at(10, 33, 900, 1084),
  ],
  [
    "smaller than the smallest size",
    [laptop],
    at(10, 40, 1, 299),
    at(10, 40, 400, 300),
  ],
  [
    "on a display smaller than the smallest size",
    [at(0, 0, 320, 200)],
    at(5, 5, 900, 700),
    at(0, 0, 320, 200),
  ],
])("a window %s moves whole", (_, displays, saved, moved) => {
  expect(placeOn(displays, saved)).toEqual(moved);
});

test("without a display a window stays where it was", () => {
  expect(placeOn([], laptop)).toEqual(laptop);
});

const anyPlace = fc.integer({ min: -(2 ** 53) + 1, max: 2 ** 53 - 1 });
const anySize = fc.integer({ min: 1, max: 2 ** 53 - 1 });
const nearby = fc.integer({ min: -5000, max: 5000 });
const size = fc.integer({ min: 400, max: 6000 });
const display = fc.record({ x: nearby, y: nearby, width: size, height: size });
const window = fc.oneof(
  fc.record({ x: nearby, y: nearby, width: size, height: size }),
  fc.record({ x: anyPlace, y: anyPlace, width: anySize, height: anySize }),
);

test("wherever a window was, its top row can be reached, and it stays there", async () => {
  await fc.assert(
    fc.property(
      fc.array(display, { minLength: 1, maxLength: 4 }),
      window,
      (displays, saved) => {
        const placed = placeOn(displays, saved);
        const holding = displays.filter(
          (each) =>
            placed.y >= each.y &&
            placed.y + 40 <= each.y + each.height &&
            Math.min(placed.x + placed.width, each.x + each.width) -
              Math.max(placed.x, each.x) >=
              100,
        );
        expect(holding).not.toEqual([]);
        expect(
          displays.some(
            (each) =>
              placed.width <= each.width && placed.height <= each.height,
          ),
        ).toBe(true);
        expect(placed.width).toBeGreaterThanOrEqual(400);
        expect(placed.height).toBeGreaterThanOrEqual(300);
        expect(placeOn(displays, placed)).toEqual(placed);
      },
    ),
  );
});

async function stateWith(text?: string) {
  const folder = await mkdtemp(join(tmpdir(), "mental-window-"));
  onTestFinished(() => rm(folder, { recursive: true }));
  const path = join(folder, "main-window.json");
  if (text !== undefined) await writeFile(path, text);
  const tell = vi.fn();
  return { folder, path, tell, state: new WindowState(folder, tell) };
}

const stored = (changed: object = {}) =>
  JSON.stringify({
    format: 1,
    bounds: at(10, 40, 900, 700),
    mode: "maximized",
    zoomLevel: 1.5,
    ...changed,
  });

test("what was saved is read", async () => {
  const { state } = await stateWith(stored());
  await state.read();
  expect(state).toMatchObject({ mode: "maximized", zoomLevel: 1.5 });
  expect(state.problems()).toEqual([]);
});

test.each([
  ["the lowest", ZOOM.lowest, ZOOM.lowest],
  ["just below the lowest", ZOOM.lowest - 0.001, ZOOM.lowest],
  ["just above the lowest", ZOOM.lowest + 0.001, ZOOM.lowest + 0.001],
  ["the highest", ZOOM.highest, ZOOM.highest],
  ["just above the highest", ZOOM.highest + 0.001, ZOOM.highest],
  ["just below the highest", ZOOM.highest - 0.001, ZOOM.highest - 0.001],
])("a zoom level at %s is kept in range", async (_, zoomLevel, kept) => {
  expect(ZOOM.highest).toBeGreaterThan(ZOOM.lowest);
  const { state } = await stateWith(stored({ zoomLevel }));
  await state.read();
  expect(state.zoomLevel).toBe(kept);
});

test.each([
  ["a fraction", { bounds: at(0.5, 0, 900, 700) }],
  ["no width", { bounds: at(0, 0, 0, 700) }],
  ["a negative height", { bounds: at(0, 0, 900, -1) }],
  ["a place too far for a number", { bounds: at(2 ** 53, 0, 900, 700) }],
  ["a missing side", { bounds: { x: 0, y: 0, width: 900 } }],
  ["no number", { bounds: at(Number.NaN, 0, 900, 700) }],
  ["an unknown mode", { mode: "minimized" }],
  ["a zoom that is no number", { zoomLevel: Number.NaN }],
  ["a newer format", { format: 2 }],
])(
  "a file with %s starts with the usual window, and says why",
  async (_, changed) => {
    const { state, path, folder } = await stateWith(stored(changed));
    await state.read();
    expect(state).toMatchObject({ mode: "normal", zoomLevel: 0 });
    expect(state.problems()).toEqual([
      {
        category: "validation",
        message: expect.stringContaining(
          `The app can't tell where the main window was and how far it was zoomed, since ${path} can't be read:`,
        ),
      },
    ]);
    expect(await readdir(folder)).toEqual(["main-window.json"]);
  },
);

test("a disk that doesn't answer holds the start for its limit only", async () => {
  const { state, path } = await stateWith();
  execFileSync("mkfifo", [path], { timeout: 10_000 });
  await state.read(50);
  expect(state).toMatchObject({ mode: "normal", zoomLevel: 0 });
  expect(state.problems()).toEqual([
    {
      category: "unavailable",
      message: `The app can't tell where the main window was and how far it was zoomed, since ${path} took longer than 0.05 s to read. Move, resize or zoom the main window, and the app writes the file again.`,
    },
  ]);
  await writeFile(path, stored());
});
