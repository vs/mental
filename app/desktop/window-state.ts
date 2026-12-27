import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type * as Electron from "electron";
import { z } from "zod";
import type { HostError } from "../host/contract.ts";
import { SavedFile } from "./saved-file.ts";

type Rectangle = Electron.Rectangle;

/** How far the "View" menu goes at a press, in Electron's zoom levels. */
export type ZoomChange = "in" | "out" | "reset";

const ZOOM_STEPS = { in: 0.5, out: -0.5 };

/** The levels of 25% and 500%, the furthest that Chromium goes. */
export const ZOOM = {
  lowest: Math.log(0.25) / Math.log(1.2),
  highest: Math.log(5) / Math.log(1.2),
};

/** What of the window's top row must be on a display to move it by. */
const GRIP = { width: 100, height: 40 };

const SMALLEST = { width: 400, height: 300 };

const READ_LIMIT_MS = 2_000;

/** Longer than between two frames of macOS's own change of a window's size. */
const CALM_MS = 200;

const CHANGES = [
  "resize",
  "move",
  "maximize",
  "unmaximize",
  "restore",
  "enter-full-screen",
  "leave-full-screen",
] as const;

const stateFile = z.strictObject({
  format: z.literal(1),
  /** `null` until a main window opened. */
  bounds: z
    .strictObject({
      x: z.int(),
      y: z.int(),
      width: z.int().positive(),
      height: z.int().positive(),
    })
    .nullable(),
  mode: z.enum(["normal", "maximized", "full-screen"]),
  zoomLevel: z.number().transform(inZoomRange),
});

type State = z.infer<typeof stateFile>;

/**
 * Where the main window is and how far both windows are zoomed, now and at the
 * next start. The size kept is the one the window has when it is neither
 * maximized nor full screen.
 */
export class WindowState {
  readonly #file: SavedFile<State>;
  readonly #tell: () => void;
  #state: State = { format: 1, bounds: null, mode: "normal", zoomLevel: 0 };
  #problem: HostError | null = null;

  /** `tell` is called when `problems` gives something else than before. */
  constructor(dataFolder: string, tell: () => void) {
    this.#tell = tell;
    this.#file = new SavedFile(
      {
        path: join(dataFolder, "main-window.json"),
        schema: stateFile,
        holds: "where the main window was and how far it was zoomed",
        renew: "move, resize or zoom the main window",
      },
      (problem) => this.#noteSave(problem),
    );
  }

  get mode(): State["mode"] {
    return this.#state.mode;
  }

  get zoomLevel(): number {
    return this.#state.zoomLevel;
  }

  /** What can't be read never stops the start: the window is the usual one. */
  async read(limitMs = READ_LIMIT_MS): Promise<void> {
    const reply = await this.#file.readWithin(limitMs);
    if (!reply.ok) this.#problem = reply.error;
    else if (reply.value !== null) this.#state = reply.value;
  }

  /** Not as "unavailable": the page would offer to try again, which is no help. */
  problems(): HostError[] {
    if (this.#problem === null) return [];
    return [{ category: "validation", message: this.#problem.message }];
  }

  zoom(change: ZoomChange): void {
    const { zoomLevel } = this.#state;
    this.#change({
      zoomLevel:
        change === "reset" ? 0 : inZoomRange(zoomLevel + ZOOM_STEPS[change]),
    });
  }

  boundsOn(displays: Rectangle[]): Rectangle | null {
    return this.#state.bounds && placeOn(displays, this.#state.bounds);
  }

  /**
   * Keeps what a new main window is changed to. The place it opens at, which can
   * be another than the one saved, isn't a change. While the app is windowless
   * the window is never maximized or full screen, and the mode saved stays.
   */
  follow(window: Electron.BrowserWindow, isWindowless: boolean): void {
    this.#state = { ...this.#state, bounds: window.getBounds() };
    const take = () => {
      if (window.isDestroyed() || window.isMinimized()) return;
      this.#change({
        ...(window.isNormal() && { bounds: window.getBounds() }),
        ...(!isWindowless && { mode: modeOf(window) }),
      });
    };
    let calm: NodeJS.Timeout | undefined;
    const takeOnceCalm = () => {
      clearTimeout(calm);
      calm = setTimeout(take, CALM_MS);
    };
    for (const event of CHANGES) window.on(event as "resize", takeOnceCalm);
    window.once("close", () => {
      for (const event of CHANGES) window.off(event as "resize", takeOnceCalm);
      clearTimeout(calm);
      take();
      this.flush();
    });
  }

  /** Begins at once to write what isn't written yet. */
  flush(): void {
    void this.#file.flush();
  }

  #change(change: Partial<State>): void {
    const state = { ...this.#state, ...change };
    if (isDeepStrictEqual(state, this.#state)) return;
    this.#state = state;
    this.#file.save(state);
  }

  /** Also in the log, since no page is left to show what fails at a quit. */
  #noteSave(problem: HostError | null): void {
    if (problem) console.error(problem.message);
    if (problem === this.#problem) return;
    this.#problem = problem;
    this.#tell();
  }
}

function modeOf(window: Electron.BrowserWindow): State["mode"] {
  if (window.isFullScreen()) return "full-screen";
  return window.isMaximized() ? "maximized" : "normal";
}

function inZoomRange(level: number): number {
  return clamp(level, ZOOM.lowest, ZOOM.highest);
}

/**
 * Where a window saved at `saved` opens on the displays of now, which are given
 * without their menu bars. It stays where it was if it can be moved from there
 * and is no larger than all of them, and else goes whole onto the nearest one.
 */
export function placeOn(displays: Rectangle[], saved: Rectangle): Rectangle {
  const window = {
    ...saved,
    width: Math.max(saved.width, SMALLEST.width),
    height: Math.max(saved.height, SMALLEST.height),
  };
  const fits = displays.some(
    ({ width, height }) => window.width <= width && window.height <= height,
  );
  if (fits && displays.some((display) => hasGrip(display, window))) {
    return window;
  }
  const [nearest] = displays.toSorted(
    (one, other) => distance(one, window) - distance(other, window),
  );
  return nearest === undefined ? saved : moveInto(nearest, window);
}

function hasGrip(display: Rectangle, window: Rectangle): boolean {
  const right = Math.min(window.x + window.width, display.x + display.width);
  return (
    right - Math.max(window.x, display.x) >= GRIP.width &&
    window.y >= display.y &&
    window.y + GRIP.height <= display.y + display.height
  );
}

/** Between the middles of the two. */
function distance(one: Rectangle, other: Rectangle): number {
  return Math.hypot(
    one.x + one.width / 2 - (other.x + other.width / 2),
    one.y + one.height / 2 - (other.y + other.height / 2),
  );
}

function moveInto(display: Rectangle, window: Rectangle): Rectangle {
  const width = Math.min(window.width, display.width);
  const height = Math.min(window.height, display.height);
  return {
    x: clamp(window.x, display.x, display.x + display.width - width),
    y: clamp(window.y, display.y, display.y + display.height - height),
    width,
    height,
  };
}

function clamp(value: number, lowest: number, highest: number): number {
  return Math.min(Math.max(value, lowest), highest);
}
