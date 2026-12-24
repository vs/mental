import assert from "node:assert/strict";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type * as Electron from "electron";
import type { EventName, Payload, RequestName } from "../host/contract.ts";
import type { PageName, Windows } from "./handlers.ts";

type WindowParts = Pick<
  typeof Electron,
  "app" | "BrowserWindow" | "dialog" | "screen"
>;

interface Size {
  width: number;
  height: number;
}

export const uiFolder = join(import.meta.dirname, "../ui");

/** Each page may ask for what it shows or does, and for nothing else. */
const pages: Record<
  PageName,
  { file: string; size: Size; asks: readonly RequestName[] }
> = {
  main: {
    file: join(uiFolder, "index.html"),
    size: { width: 1280, height: 800 },
    asks: [
      "workspace.list",
      "workspace.switch",
      "workspace.manage",
      "workspace.trust",
      "files.list",
      "files.read",
      "libraries.list",
      "links.list",
    ],
  },
  manage: {
    file: join(uiFolder, "manage.html"),
    size: { width: 820, height: 540 },
    asks: [
      "workspace.list",
      "workspace.create",
      "workspace.rename",
      "workspace.remove",
      "workspace.open",
      "workspace.link",
      "workspace.unlink",
      "workspace.locate",
    ],
  },
};

/** With the overlay, the page's `titlebar-area-x` says where they end. */
const buttonsInTopRow = {
  titleBarStyle: "hidden",
  titleBarOverlay: { height: 40 },
  trafficLightPosition: { x: 14, y: 14 },
} as const;

/**
 * The app's windows, at most one for each page. Started with `--without-focus`,
 * as tests do, the app never takes the focus from another app and opens its
 * windows on the smallest display.
 */
export class AppWindows implements Windows {
  readonly #electron: WindowParts;
  readonly #open = new Map<PageName, Electron.BrowserWindow>();
  readonly #firstLoads = new WeakMap<Electron.BrowserWindow, Promise<void>>();

  constructor(electron: WindowParts) {
    this.#electron = electron;
  }

  async show(page: PageName, repository?: string): Promise<void> {
    const open = this.#open.get(page);
    if (open === undefined) {
      const window = this.#create(page);
      const loaded = this.#loadFirst(window, page, repository);
      this.#firstLoads.set(window, loaded);
      await loaded;
      return;
    }
    this.#bringToFront(open);
    await this.#firstLoads.get(open);
    if (repository !== undefined && this.#open.get(page) === open) {
      await this.#load(open, page, repository);
    }
  }

  showAgain(): void {
    const open = this.#open.get("main") ?? this.#open.get("manage");
    if (open !== undefined) this.#bringToFront(open);
  }

  close(page: PageName): void {
    this.#open.get(page)?.close();
  }

  send<E extends EventName>(event: E, payload: Payload<E>): void {
    for (const { webContents } of this.#open.values()) {
      webContents.send("event", event, payload);
    }
  }

  async pickFolder(): Promise<string | null> {
    const window = this.#open.get("manage");
    assert(window, "Only Manage Workspaces asks for a folder.");
    const { filePaths } = await this.#electron.dialog.showOpenDialog(window, {
      properties: ["openDirectory"],
    });
    // A closing window's picker names the folder it stood on, as if picked.
    if (this.#open.get("manage") !== window) return null;
    return filePaths[0] ?? null;
  }

  async #loadFirst(
    window: Electron.BrowserWindow,
    page: PageName,
    repository: string | undefined,
  ): Promise<void> {
    try {
      await this.#load(window, page, repository);
    } catch (error) {
      this.#open.delete(page);
      window.destroy();
      throw error;
    }
  }

  /** The page finds the repository it opens at after the `#` of its address. */
  async #load(
    window: Electron.BrowserWindow,
    page: PageName,
    repository: string | undefined,
  ): Promise<void> {
    const at = repository === undefined ? {} : { hash: repository };
    await window.loadFile(pages[page].file, at).catch((error: unknown) => {
      if (this.#open.get(page) === window) throw error;
    });
  }

  #create(page: PageName): Electron.BrowserWindow {
    const { BrowserWindow, screen } = this.#electron;
    const quiet = isQuiet(this.#electron);
    const { size } = pages[page];
    const window = new BrowserWindow({
      ...(quiet ? placeOnSmallest(screen.getAllDisplays(), size) : size),
      show: !quiet,
      ...(process.platform === "darwin" && buttonsInTopRow),
      webPreferences: {
        preload: join(import.meta.dirname, "preload.cjs"),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });
    this.#open.set(page, window);
    window.once("close", () => this.#open.delete(page));
    if (quiet) window.showInactive();
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-frame-navigate", (event) =>
      event.preventDefault(),
    );
    return window;
  }

  #bringToFront(window: Electron.BrowserWindow): void {
    if (window.isMinimized()) window.restore();
    if (isQuiet(this.#electron)) {
      window.showInactive();
      return;
    }
    window.show();
    // macOS keeps another app in front unless the focus is taken from it.
    this.#electron.app.focus({ steal: true });
  }
}

export function isQuiet({ app }: Pick<typeof Electron, "app">): boolean {
  return app.commandLine.hasSwitch("without-focus");
}

export function mayAsk(
  frame: Electron.WebFrameMain | null,
  name: string,
): boolean {
  if (frame?.parent !== null) return false;
  const file = filePath(frame.url);
  return Object.values(pages).some(
    (page) => page.file === file && page.asks.some((each) => each === name),
  );
}

export function filePath(url: string): string | undefined {
  try {
    return fileURLToPath(url);
  } catch {
    return undefined;
  }
}

function placeOnSmallest(
  displays: Electron.Display[],
  wanted: Size,
): Electron.Rectangle {
  const area = ({ size }: Electron.Display) => size.width * size.height;
  const { workArea } = displays.reduce((smallest, display) =>
    area(display) < area(smallest) ? display : smallest,
  );
  const width = Math.min(wanted.width, workArea.width);
  const height = Math.min(wanted.height, workArea.height);
  return {
    x: Math.round(workArea.x + (workArea.width - width) / 2),
    y: Math.round(workArea.y + (workArea.height - height) / 2),
    width,
    height,
  };
}
