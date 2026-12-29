import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type * as Electron from "electron";
import type {
  EventName,
  HostError,
  MenuCommand,
  PageName,
  Payload,
  RequestName,
} from "../host/contract.ts";
import { Failure } from "./failure.ts";
import type { Windows } from "./handlers.ts";
import { menuTemplate } from "./menu.ts";
import { WindowState, type ZoomChange } from "./window-state.ts";

type WindowParts = Pick<
  typeof Electron,
  | "app"
  | "BaseWindow"
  | "BrowserWindow"
  | "Menu"
  | "dialog"
  | "screen"
  | "shell"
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
      "menu.show",
      "workspace.list",
      "workspace.switch",
      "workspace.manage",
      "workspace.trust",
      "workspace.addLibrary",
      "view.read",
      "view.save",
      "files.gone",
      "files.list",
      "files.read",
      "files.image",
      "web.open",
      "navigation.declaration",
      "navigation.hover",
      "usages.find",
      "usages.cancel",
      "names.search",
      "names.cancel",
      "libraries.list",
      "links.list",
      "servers.keep",
      "servers.restart",
      "servers.pick",
      "build.start",
      "build.list",
      "build.cancel",
      "model.read",
    ],
  },
  manage: {
    file: join(uiFolder, "manage.html"),
    size: { width: 820, height: 540 },
    asks: [
      "menu.show",
      "workspace.list",
      "workspace.create",
      "workspace.rename",
      "workspace.remove",
      "workspace.open",
      "workspace.add",
      "workspace.drop",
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
 * The app's windows, at most one for each page. Started with `--windowless`, as
 * tests do on macOS, the app has its windows but never shows them.
 */
export class AppWindows implements Windows {
  readonly #electron: WindowParts;
  readonly #state: WindowState;
  readonly #open = new Map<PageName, Electron.BrowserWindow>();
  readonly #commands = new Map<PageName, MenuCommand[]>();
  readonly #firstLoads = new WeakMap<Electron.BrowserWindow, Promise<void>>();
  readonly #loading = new Set<Electron.BrowserWindow>();
  readonly #onMainClosed: (() => void)[] = [];
  #asking: Promise<void> | undefined;
  #saveQuestion: Promise<"wait" | "quit"> | undefined;

  constructor(electron: WindowParts) {
    this.#electron = electron;
    this.#state = new WindowState(electron.app.getPath("userData"), () =>
      this.send("workspace.changed", { dropped: [], located: [] }),
    );
  }

  /** To be awaited before the first window opens, as it was left. */
  readState(): Promise<void> {
    return this.#state.read();
  }

  problems(): HostError[] {
    return this.#state.problems();
  }

  onMainClosed(listener: () => void): void {
    this.#onMainClosed.push(listener);
  }

  async show(page: PageName, repository?: string): Promise<void> {
    const open = this.#open.get(page);
    if (open === undefined) {
      const window = page === "main" ? this.#createMain() : this.#create(page);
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

  isOpen(page: PageName): boolean {
    return this.#open.has(page);
  }

  close(page: PageName): void {
    this.#open.get(page)?.close();
  }

  /** Unlike `close`, this needs no answer from the pages. */
  destroyAll(): void {
    for (const [page, window] of this.#open) {
      this.#forget(page, window);
      window.destroy();
    }
  }

  send<E extends EventName>(event: E, payload: Payload<E>): void {
    for (const { webContents } of this.#open.values()) {
      webContents.send("event", event, payload);
    }
  }

  setCommands(page: PageName, commands: MenuCommand[]): void {
    this.#commands.set(page, commands);
    this.#showMenu();
  }

  /** Of the window with the focus, or of the newest while none has it. */
  #showMenu(): void {
    const { app, Menu } = this.#electron;
    const open = [...this.#open];
    const [page] = open.find(([, window]) => window.isFocused()) ??
      open.at(-1) ?? ["main" as const];
    const template = menuTemplate({
      page,
      commands: this.#commands.get(page) ?? [],
      isPackaged: app.isPackaged,
      onRun: (id) => this.send("command.run", { page, id }),
      onZoom: (change) => this.#zoom(change),
    });
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  }

  #zoom(change: ZoomChange): void {
    this.#state.zoom(change);
    for (const { webContents } of this.#open.values()) {
      webContents.setZoomLevel(this.#state.zoomLevel);
    }
    // No window is left whose close would save it before a quit.
    if (this.#open.size === 0) this.#state.flush();
  }

  pickFolder(): Promise<string | null> {
    return this.#pick("manage", "folder", ["openDirectory"]);
  }

  /** Not what a symbolic link leads to: rustup tells by the name what it stands for. */
  pickProgram(): Promise<string | null> {
    return this.#pick("main", "program", [
      "openFile",
      "showHiddenFiles",
      "noResolveAliases",
    ]);
  }

  async openInBrowser(address: string): Promise<void> {
    if (isWindowless(this.#electron)) {
      throw new Failure({
        category: "unavailable",
        message:
          "The app can't open your browser without showing a window. Start it without --windowless.",
      });
    }
    try {
      await this.#electron.shell.openExternal(address);
    } catch (error) {
      throw new Failure({
        category: "unavailable",
        message: `Your browser didn't open: ${error}. Choose a default browser in the system's settings, or copy the address into one yourself: ${address}`,
      });
    }
  }

  /** Asks what a quit does about saves that don't end, until `signal` aborts. */
  askAboutSave(paths: string[], signal: AbortSignal): Promise<"wait" | "quit"> {
    this.#saveQuestion ??= this.#showSaveQuestion(paths, signal).finally(() => {
      this.#saveQuestion = undefined;
    });
    return this.#saveQuestion;
  }

  async #showSaveQuestion(
    paths: string[],
    signal: AbortSignal,
  ): Promise<"wait" | "quit"> {
    const message = "The last change isn't saved yet";
    const detail = `Still being written:\n${paths.join("\n")}\n\nA network volume or a disk may not answer: connect it again and keep waiting, and the app quits once the save is done. If you quit now, every change that isn't saved yet is lost, and what was saved before stays.`;
    if (isWindowless(this.#electron)) {
      console.error(`${message}\n${detail}`);
      return "wait";
    }
    const { app, BaseWindow, dialog } = this.#electron;
    // On macOS a box without a window blocks the app, which then can't see that
    // the save is done. Only a window that isn't closable keeps its box when
    // the user quits again; on Linux every window is.
    const holder = new BaseWindow({
      width: 480,
      height: 320,
      frame: false,
      transparent: true,
      closable: false,
    });
    holder.on("close", (event) => event.preventDefault());
    try {
      app.focus({ steal: true });
      const { response } = await dialog.showMessageBox(holder, {
        type: "warning",
        message,
        detail,
        buttons: ["Keep waiting", "Quit without the last change"],
        defaultId: 0,
        cancelId: 0,
        signal,
      });
      return response === 1 ? "quit" : "wait";
    } finally {
      holder.destroy();
    }
  }

  async #pick(
    page: PageName,
    what: string,
    properties: Electron.OpenDialogOptions["properties"] & object,
  ): Promise<string | null> {
    const window = this.#open.get(page);
    assert(window, `Only the ${page} page asks for a ${what}.`);
    if (isWindowless(this.#electron)) {
      throw new Failure({
        category: "unavailable",
        message: `The app can't ask for a ${what} without showing a window. Start it without --windowless.`,
      });
    }
    const { dialog } = this.#electron;
    const { filePaths } = await dialog.showOpenDialog(window, { properties });
    // A closing window's picker names what it stood on, as if picked.
    if (this.#open.get(page) !== window) return null;
    return filePaths[0] ?? null;
  }

  async #loadFirst(
    window: Electron.BrowserWindow,
    page: PageName,
    repository: string | undefined,
  ): Promise<void> {
    this.#loading.add(window);
    try {
      await this.#load(window, page, repository);
    } catch (error) {
      this.#open.delete(page);
      window.destroy();
      throw error;
    } finally {
      this.#loading.delete(window);
    }
  }

  #forget(page: PageName, window: Electron.BrowserWindow): void {
    this.#open.delete(page);
    this.#commands.delete(page);
    this.#state.flush();
    this.#showMenu();
    if (page === "main") for (const tell of this.#onMainClosed) tell();
    if (this.#loading.has(window)) this.#askDisk();
  }

  /** Once at a time: each read that a dead disk holds has a thread of Node's. */
  #askDisk(): void {
    this.#asking ??= readPageFiles()
      .catch(() => {})
      .finally(() => {
        this.#asking = undefined;
      });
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

  /** As it was left. A window that shows before it is maximized would jump. */
  #createMain(): Electron.BrowserWindow {
    const windowless = isWindowless(this.#electron);
    const displays = this.#electron.screen.getAllDisplays();
    const { mode } = this.#state;
    const window = this.#create("main", {
      ...this.#state.boundsOn(displays.map(({ workArea }) => workArea)),
      show: !windowless && mode !== "maximized",
    });
    this.#state.follow(window, windowless);
    if (!windowless && mode === "maximized") {
      window.maximize();
      window.show();
    }
    if (!windowless && mode === "full-screen") window.setFullScreen(true);
    return window;
  }

  #create(
    page: PageName,
    asLeft: Electron.BrowserWindowConstructorOptions = {
      show: !isWindowless(this.#electron),
    },
  ): Electron.BrowserWindow {
    const window = new this.#electron.BrowserWindow({
      ...pages[page].size,
      ...asLeft,
      ...(process.platform === "darwin" && buttonsInTopRow),
      webPreferences: {
        preload: join(import.meta.dirname, "preload.cjs"),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });
    this.#open.set(page, window);
    this.#showMenu();
    window.on("focus", () => this.#showMenu());
    window.once("close", () => this.#forget(page, window));
    // Else Chromium keeps a level for each page itself, and puts it back.
    window.webContents.setZoomMode("isolated");
    // A page has no level before it is there.
    window.webContents.on("did-navigate", () =>
      window.webContents.setZoomLevel(this.#state.zoomLevel),
    );
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-frame-navigate", (event) =>
      event.preventDefault(),
    );
    return window;
  }

  #bringToFront(window: Electron.BrowserWindow): void {
    if (isWindowless(this.#electron)) return;
    if (window.isMinimized()) window.restore();
    window.show();
    // macOS keeps another app in front unless the focus is taken from it.
    this.#electron.app.focus({ steal: true });
  }
}

/**
 * Chromium goes on reading the files of a page whose window is gone, and a quit
 * waits for it without a word. The same reads by Node tell the quit whether the
 * disk answers. They go one by one: Node has few threads for the disk.
 */
async function readPageFiles(): Promise<void> {
  for (const name of await readdir(uiFolder, { recursive: true })) {
    await readFile(join(uiFolder, name)).catch(() => {});
  }
}

function isWindowless({ app }: Pick<typeof Electron, "app">): boolean {
  return app.commandLine.hasSwitch("windowless");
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
