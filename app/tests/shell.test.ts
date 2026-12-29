import { EventEmitter } from "node:events";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause, setImmediate } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import * as fc from "fast-check";
import {
  afterEach,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { Failure } from "../desktop/failure.ts";
import { isWriting } from "../desktop/files/atomic.ts";
import type * as Quit from "../desktop/quit.ts";
import { SAVE_DELAY_MS } from "../desktop/saved-file.ts";
import { startShell } from "../desktop/shell.ts";
import { ZOOM } from "../desktop/window-state.ts";
import { AppWindows } from "../desktop/windows.ts";
import {
  type Handlers,
  type Host,
  type HostError,
  type PageName,
  requests,
} from "../host/contract.ts";
import { MOST_ADDRESS } from "../host/web-address.ts";
import { REAL_SYSTEM_MS, SYSTEM_WAIT } from "./support/limits.ts";
import { recorded } from "./support/recorded-host.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

const uiFolder = join(import.meta.dirname, "../ui");
const pageUrl = pathToFileURL(join(uiFolder, "index.html")).href;
const manageUrl = pathToFileURL(join(uiFolder, "manage.html")).href;

type ShellParts = Parameters<typeof startShell>[0];
type WindowParts = ConstructorParameters<typeof AppWindows>[0];
type Options = Electron.BrowserWindowConstructorOptions;
type MenuItem = Electron.MenuItemConstructorOptions;
type Listener = (...values: unknown[]) => unknown;

function standInApp(dataFolder: string) {
  return Object.assign(new EventEmitter(), {
    isPackaged: true,
    whenReady: vi.fn(async () => {}),
    getPath: vi.fn(() => dataFolder),
    quit: vi.fn(),
    exit: vi.fn(),
    requestSingleInstanceLock: vi.fn(() => true),
    releaseSingleInstanceLock: vi.fn(),
    focus: vi.fn(),
    commandLine: { hasSwitch: vi.fn((_name: string) => false) },
  });
}

/** What a window is without its page. */
class StandInFrame extends EventEmitter {
  isFocused = vi.fn(() => false);
  isMinimized = vi.fn(() => false);
  restore = vi.fn();
  show = vi.fn();
  close = vi.fn(() => void this.emit("close"));
  destroy = vi.fn(() => void this.isDestroyed.mockReturnValue(true));
  isDestroyed = vi.fn(() => false);
  isMaximized = vi.fn(() => false);
  isFullScreen = vi.fn(() => false);
  isNormal = () =>
    !this.isMinimized() && !this.isMaximized() && !this.isFullScreen();
  getBounds = vi.fn(() => {
    const { x = 224, y = 158, width, height } = this.options;
    return { x, y, width, height };
  });
  maximize = vi.fn();
  setFullScreen = vi.fn();
  readonly options: Options;
  constructor(options: Options) {
    super();
    this.options = options;
  }
}

const workArea = { x: 0, y: 33, width: 1728, height: 1084 };

function standInElectron(dataFolder: string) {
  const app = standInApp(dataFolder);
  const kept: Record<string, Listener> = {};
  const windows: StandInWindow[] = [];
  class StandInWindow extends StandInFrame {
    guardsAtLoad: unknown[] = [];
    loadFile = vi.fn(async (_path: string, _at: object) => {
      const listened = this.webContents.eventNames();
      this.guardsAtLoad = [...Object.keys(kept), ...listened];
    });
    webContents = Object.assign(new EventEmitter(), {
      send: vi.fn(),
      setZoomMode: vi.fn(),
      setZoomLevel: vi.fn(),
      setWindowOpenHandler: (handler: Listener) => {
        kept.open = handler;
      },
    });
    constructor(options: Options) {
      super(options);
      windows.push(this);
    }
  }
  const askers: StandInAsker[] = [];
  class StandInAsker extends EventEmitter {
    destroy = vi.fn();
    readonly options: object;
    constructor(options: object) {
      super();
      this.options = options;
      askers.push(this);
    }
  }
  const ipcMain = {
    handle: (channel: string, listener: Listener) => {
      kept[channel] = listener;
    },
  };
  const dialog = standInDialog();
  const shell = { openExternal: vi.fn(async (_address: string) => {}) };
  const Menu = {
    buildFromTemplate: (template: MenuItem[]) => template,
    setApplicationMenu: vi.fn((_menu: MenuItem[]) => {}),
  };
  const parts = {
    app,
    screen: { getAllDisplays: () => [{ workArea }] },
    BaseWindow: StandInAsker,
    BrowserWindow: StandInWindow,
    Menu,
    session: standInSession(kept),
    ipcMain,
    dialog,
    shell,
  };
  const call = (name: string, ...values: unknown[]) => kept[name]?.(...values);
  return { parts, windows, askers, call };
}

const standInDialog = () => ({
  showOpenDialog: vi.fn(async (_window: object, _options: object) => ({
    filePaths: ["/code/shared"],
  })),
  showMessageBox: vi.fn(async (_window: object, _options: object) => ({
    response: 0,
  })),
  showErrorBox: vi.fn(),
});

function standInSession(kept: Record<string, Listener>) {
  return {
    defaultSession: {
      webRequest: {
        onBeforeRequest: (listener: Listener) => {
          kept["session-request"] = listener;
        },
      },
      setPermissionRequestHandler: (handler: Listener) => {
        kept.askPermission = handler;
      },
      setPermissionCheckHandler: (handler: Listener) => {
        kept.checkPermission = handler;
      },
    },
  };
}

const handlers = Object.fromEntries(
  Object.entries(recorded).map(([name, answer]) => [
    name,
    async (params: never) => {
      const reply = answer(params);
      return reply.ok ? reply.value : reply.error;
    },
  ]),
) as unknown as Handlers;

let electron: ReturnType<typeof standInElectron>;
let root: string;

const { platform } = process;

function runOn(system: NodeJS.Platform) {
  Object.defineProperty(process, "platform", { value: system });
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "mental-shell-"));
  electron = standInElectron(root);
  vi.resetModules();
});

afterEach(async () => {
  await rm(root, { recursive: true });
  vi.unstubAllEnvs();
  runOn(platform);
  vi.doUnmock("electron");
  vi.doUnmock("../desktop/shell.ts");
});

/** Starts the app with the window of one page. */
async function start(page: PageName = "main"): Promise<AppWindows> {
  const windows = new AppWindows(electron.parts as unknown as WindowParts);
  const parts = electron.parts as unknown as ShellParts;
  await startShell(parts, windows, handlers, () => windows.show(page));
  return windows;
}

test("the window shows the page without Node", async () => {
  await start();
  expect(electron.windows).toHaveLength(1);
  const [window] = electron.windows;
  expect(window?.options.webPreferences).toEqual({
    preload: join(import.meta.dirname, "../desktop/preload.cjs"),
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
  });
  expect(window?.loadFile).toHaveBeenCalledWith(
    join(uiFolder, "index.html"),
    {},
  );
});

test("Manage Workspaces has a window of its own, as closed as the first", async () => {
  const windows = await start();
  await windows.show("manage");
  const [main, manage] = electron.windows;
  expect(manage?.loadFile).toHaveBeenCalledExactlyOnceWith(
    join(uiFolder, "manage.html"),
    {},
  );
  expect(manage?.options).toEqual({
    ...main?.options,
    width: 820,
    height: 540,
  });
  expect(manage?.guardsAtLoad).toEqual(main?.guardsAtLoad);
});

test("Manage Workspaces asked for twice is one window, brought to the front", async () => {
  const windows = await start();
  const repository = "6f0f2f0e-55a5-4c0e-9a55-0f7e35a1c001";
  await Promise.all([windows.show("manage"), windows.show("manage")]);
  expect(electron.windows).toHaveLength(2);
  const manage = electron.windows[1];
  expect(manage?.show).toHaveBeenCalledOnce();
  manage?.isMinimized.mockReturnValue(true);
  await windows.show("manage", repository);
  expect(electron.windows).toHaveLength(2);
  expect(manage?.restore).toHaveBeenCalledOnce();
  expect(manage?.show).toHaveBeenCalledTimes(2);
  expect(manage?.loadFile.mock.calls.slice(1)).toEqual([
    [join(uiFolder, "manage.html"), { hash: repository }],
  ]);

  manage?.close();
  await windows.show("manage", repository);
  expect(electron.windows).toHaveLength(3);
  expect(electron.windows[2]?.loadFile.mock.calls).toEqual([
    [join(uiFolder, "manage.html"), { hash: repository }],
  ]);
});

/** Lets a test end the first load of the next window. */
function holdNextLoad() {
  const { BrowserWindow } = electron.parts;
  const load = Promise.withResolvers<void>();
  electron.parts.BrowserWindow = class extends BrowserWindow {
    override loadFile = vi.fn(() => load.promise);
  };
  return {
    ...load,
    nextLoads: () => {
      electron.parts.BrowserWindow = BrowserWindow;
    },
  };
}

test("a window whose page can't load goes, and is made again when asked for", async () => {
  const windows = await start();
  const load = holdNextLoad();
  const asked = [windows.show("manage"), windows.show("manage", "folder")];
  load.nextLoads();
  load.reject(new Error("ERR_FAILED"));
  for (const each of asked) await expect(each).rejects.toThrow("ERR_FAILED");
  const [main, failed] = electron.windows;
  expect(failed?.destroy).toHaveBeenCalledOnce();
  expect(failed?.loadFile).toHaveBeenCalledOnce();
  expect(main?.destroy).not.toHaveBeenCalled();
  windows.send("workspace.changed", { dropped: [], located: [] });
  expect(failed?.webContents.send).not.toHaveBeenCalled();

  await windows.show("manage");
  expect(electron.windows).toHaveLength(3);
  expect(electron.windows[2]?.loadFile).toHaveBeenCalledOnce();
});

test.each([
  ["opens the page at it once the page is there", false, 2],
  ["is forgotten with the window", true, 1],
])("a folder asked for while the page loads %s", async (_, closed, loads) => {
  const windows = await start();
  const load = holdNextLoad();
  const asked = [windows.show("manage"), windows.show("manage", "folder")];
  const manage = electron.windows[1];
  expect(manage?.loadFile).toHaveBeenCalledOnce();
  if (closed) windows.close("manage");
  load.resolve();
  await Promise.all(asked);
  expect(manage?.loadFile).toHaveBeenCalledTimes(loads);
  expect(windows.isOpen("manage")).toBe(!closed);
  expect(electron.windows).toHaveLength(2);
});

test("only the windows that are open hear of changes", async () => {
  const windows = await start();
  await windows.show("manage");
  const [main, manage] = electron.windows;
  const changed = { dropped: [], located: [] };
  windows.send("workspace.changed", changed);
  windows.close("main");
  windows.close("main");
  expect(main?.close).toHaveBeenCalledOnce();
  windows.send("workspace.changed", changed);
  expect(main?.webContents.send).toHaveBeenCalledTimes(1);
  expect(manage?.webContents.send.mock.calls).toEqual([
    ["event", "workspace.changed", changed],
    ["event", "workspace.changed", changed],
  ]);
});

test("only the main window tells that it closed, however it did", async () => {
  const windows = await start();
  await windows.show("manage");
  const closed = vi.fn();
  windows.onMainClosed(closed);
  windows.close("manage");
  expect(closed).not.toHaveBeenCalled();
  electron.windows[0]?.close();
  expect(closed).toHaveBeenCalledOnce();
});

/** The commands in the menu that is shown now. */
function commandsInMenu() {
  const shown = electron.parts.Menu.setApplicationMenu.mock.lastCall?.[0];
  return shown?.find(({ label }) => label === "Commands")
    ?.submenu as MenuItem[];
}
const titlesInMenu = () => commandsInMenu().map(({ label }) => label);
const commandNamed = (title: string) => [
  { id: title.toLowerCase(), title, keys: null, isEnabled: true },
];

test("the menu has the commands of the window with the focus, or the newest", async () => {
  const windows = await start();
  expect(titlesInMenu()).toEqual([]);
  windows.setCommands("main", commandNamed("Find"));
  expect(titlesInMenu()).toEqual(["Find"]);
  await windows.show("manage");
  expect(titlesInMenu()).toEqual([]);
  windows.setCommands("manage", commandNamed("Add"));
  expect(titlesInMenu()).toEqual(["Add"]);

  const [main] = electron.windows;
  main?.isFocused.mockReturnValue(true);
  main?.emit("focus");
  expect(titlesInMenu()).toEqual(["Find"]);
  windows.setCommands("manage", commandNamed("Remove"));
  expect(titlesInMenu()).toEqual(["Find"]);

  windows.close("main");
  expect(titlesInMenu()).toEqual(["Remove"]);
  windows.close("manage");
  expect(titlesInMenu()).toEqual([]);
});

test("the key that closes a tab closes only a window that has none", async () => {
  const closing = () =>
    electron.parts.Menu.setApplicationMenu.mock.lastCall?.[0]
      ?.flatMap(({ submenu }) => (submenu ?? []) as MenuItem[])
      .filter(({ accelerator }) => accelerator === "CmdOrCtrl+W")
      .map(({ role }) => role);
  const windows = await start();
  expect(closing(), "before the page says its commands").toEqual([]);
  await windows.show("manage");
  expect(closing()).toEqual(["close"]);
  windows.close("manage");
  expect(closing()).toEqual([]);
});

test("a menu item runs its command in the window it is of", async () => {
  const windows = await start();
  windows.setCommands("main", commandNamed("Find"));
  const [find] = commandsInMenu();
  find?.click?.({} as never, undefined, {} as never);
  expect(electron.windows[0]?.webContents.send.mock.calls).toEqual([
    ["event", "command.run", { page: "main", id: "find" }],
  ]);
});

test("on macOS the window's own buttons sit in the page's top row", async () => {
  runOn("darwin");
  await start();
  expect(electron.windows[0]?.options).toMatchObject({
    titleBarStyle: "hidden",
    titleBarOverlay: { height: 40 },
    trafficLightPosition: { x: 14, y: 14 },
  });
});

test("on Linux the window keeps the system's own frame", async () => {
  runOn("linux");
  await start();
  const [window] = electron.windows;
  expect(window?.options).not.toHaveProperty("titleBarStyle");
  expect(window?.options).not.toHaveProperty("titleBarOverlay");
  expect(window?.options).not.toHaveProperty("frame");
});

test.each([
  ["a page that can't load stops the start, which doesn't quit", false],
  ["closing the window while the page loads quits without a failure", true],
])("%s", async (_, closed) => {
  const { BrowserWindow } = electron.parts;
  electron.parts.BrowserWindow = class extends BrowserWindow {
    override loadFile = vi.fn(async () => {
      if (closed) this.close();
      throw new Error("ERR_FAILED");
    });
  };
  const started = start();
  if (closed) await started;
  else await expect(started).rejects.toThrow("ERR_FAILED");
  electron.parts.app.emit("window-all-closed");
  await setImmediate();
  expect(electron.parts.app.quit).toHaveBeenCalledTimes(closed ? 1 : 0);
});

test("a start that is given up while the page loads leaves no window", async () => {
  const { app } = electron.parts;
  const windows = new AppWindows(electron.parts as unknown as WindowParts);
  const parts = electron.parts as unknown as ShellParts;
  const load = holdNextLoad();
  const started = startShell(parts, windows, handlers, async () => {
    void windows.show("main");
    throw new Error("too slow");
  });
  await expect(started).rejects.toThrow("too slow");
  const [window] = electron.windows;
  expect(window?.destroy).toHaveBeenCalledOnce();
  expect(windows.isOpen("main")).toBe(false);
  app.emit("second-instance");
  expect(window?.show).not.toHaveBeenCalled();
  app.emit("window-all-closed");
  load.resolve();
  await setImmediate();
  expect(app.quit).not.toHaveBeenCalled();
});

/** What Node still waits for on the disk. */
const diskRequests = () =>
  process.getActiveResourcesInfo().filter((name) => name.startsWith("FSReq"));

test.each([
  ["is asked for the page's files when the window closes", true],
  ["isn't asked again for a page that is there", false],
])("the disk %s", async (_, loading) => {
  const windows = await start();
  await expect.poll(diskRequests, SYSTEM_WAIT).toEqual([]);
  const load = holdNextLoad();
  const shown = windows.show("manage");
  if (!loading) load.resolve();
  if (!loading) await shown;
  windows.close("manage");
  expect(diskRequests()).toHaveLength(loading ? 1 : 0);
  load.resolve();
  await shown;
  await expect.poll(diskRequests, SYSTEM_WAIT).toEqual([]);
});

test("windows closed while they load ask the disk once until it answers", async () => {
  const windows = await start();
  await expect.poll(diskRequests, SYSTEM_WAIT).toEqual([]);
  const closeWhileLoading = async () => {
    const load = holdNextLoad();
    const shown = windows.show("manage");
    windows.close("manage");
    load.resolve();
    await shown;
  };
  // No answer of the disk arrives before the next turn of the event loop.
  await closeWhileLoading();
  await closeWhileLoading();
  expect(diskRequests()).toHaveLength(1);
  await expect.poll(diskRequests, SYSTEM_WAIT).toEqual([]);
  // Node 26 doesn't list a `readFile` it waits for, so its end isn't seen.
  await expect
    .poll(async () => {
      await closeWhileLoading();
      return diskRequests();
    }, SYSTEM_WAIT)
    .toHaveLength(1);
  await expect.poll(diskRequests, SYSTEM_WAIT).toEqual([]);
});

test("the page is loaded once every guard is set", async () => {
  await start();
  expect(electron.windows[0]?.guardsAtLoad.sort()).toEqual([
    "askPermission",
    "checkPermission",
    "did-navigate",
    "open",
    "request",
    "session-request",
    "will-frame-navigate",
  ]);
});

function isCanceled(url: string) {
  const answer = vi.fn();
  electron.call("session-request", { url }, answer);
  expect(answer).toHaveBeenCalledOnce();
  return answer.mock.calls[0]?.[0].cancel;
}

test.each([
  ["index.html", false],
  ["index.html#section", false],
  ["assets/index.js", false],
  ["../package.json", true],
  ["%2e%2e/package.json", true],
  ["..%2fpackage.json", true],
  ["../ui-other/index.js", true],
  ["file:///etc/hosts", true],
  ["//elsewhere/index.html", true],
  ["http://localhost/index.html", true],
  ["ws://localhost/", true],
])("a request to %s is canceled: %s", async (address, canceled) => {
  await start();
  expect(isCanceled(new URL(address, pageUrl).href)).toBe(canceled);
});

test("a request to any other address is canceled", async () => {
  await start();
  await fc.assert(
    fc.property(
      fc.oneof(
        fc.webUrl(),
        fc.webPath().map((path) => `file://${path}`),
        fc.string(),
      ),
      (url) => {
        expect(isCanceled(url)).toBe(true);
      },
    ),
  );
});

test("opening a window and leaving the page are refused", async () => {
  await start();
  expect(electron.call("open", { url: pageUrl })).toEqual({ action: "deny" });
  const preventDefault = vi.fn();
  electron.windows[0]?.webContents.emit("will-frame-navigate", {
    preventDefault,
  });
  expect(preventDefault).toHaveBeenCalledOnce();
});

test("every permission is refused", async () => {
  await start();
  const answer = vi.fn();
  electron.call("askPermission", {}, "media", answer);
  expect(answer).toHaveBeenCalledExactlyOnceWith(false);
  expect(electron.call("checkPermission", {}, "clipboard-read")).toBe(false);
});

test("closing the last window quits", async () => {
  await start();
  expect(electron.parts.app.quit).not.toHaveBeenCalled();
  electron.parts.app.emit("window-all-closed");
  await setImmediate();
  expect(electron.parts.app.quit).toHaveBeenCalledOnce();
});

test("a data folder that doesn't exist yet is created", async () => {
  const folder = join(root, "not/yet");
  electron.parts.app.getPath.mockReturnValue(folder);
  await start();
  expect(electron.parts.app.getPath).toHaveBeenCalledWith("userData");
  expect(await readdir(folder)).toEqual([]);
  expect(electron.windows).toHaveLength(1);
});

test("a data folder in use is left as it is", async () => {
  await writeFile(join(root, "kept"), "kept");
  await start();
  expect(await readdir(root)).toEqual(["kept"]);
  expect(electron.windows).toHaveLength(1);
});

test.each([
  ["is a file", (path: string) => writeFile(path, "")],
  [
    "can't be written",
    (path: string) => mkdir(path).then(() => chmod(path, 0o500)),
  ],
  [
    "can't be entered",
    (path: string) => mkdir(path).then(() => chmod(path, 0o600)),
  ],
])("a data folder that %s stops the start", async (_, prepare) => {
  const { app } = electron.parts;
  const folder = join(root, "data");
  await prepare(folder);
  app.getPath.mockReturnValue(folder);
  const failure = await start().catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(Failure);
  expect((failure as Failure).message).toMatch(
    `The app's data folder ${folder} can't be written: `,
  );
  expect((failure as Failure).message).toMatch(/Make it a folder .* again\.$/);
  expect(app.requestSingleInstanceLock).not.toHaveBeenCalled();
  expect(electron.windows).toEqual([]);
});

test("a second copy quits before it opens a window or answers", async () => {
  const { app } = electron.parts;
  app.requestSingleInstanceLock.mockReturnValue(false);
  await start();
  expect(app.quit).toHaveBeenCalledOnce();
  expect(app.whenReady).not.toHaveBeenCalled();
  expect(electron.windows).toEqual([]);
  expect(electron.call("request", { senderFrame: appFrame })).toBeUndefined();
});

test.each([
  ["a window", false],
  ["a minimized window", true],
])("a second copy brings %s to the front", async (_, minimized) => {
  await start();
  expect(electron.parts.app.quit).not.toHaveBeenCalled();
  const [window] = electron.windows;
  window?.isMinimized.mockReturnValue(minimized);
  electron.parts.app.emit("second-instance");
  expect(window?.restore).toHaveBeenCalledTimes(minimized ? 1 : 0);
  expect(window?.show).toHaveBeenCalledOnce();
  expect(electron.parts.app.focus).toHaveBeenCalledWith({ steal: true });
});

test("a second copy shows Manage Workspaces when nothing else is open", async () => {
  const windows = await start("manage");
  electron.parts.app.emit("second-instance");
  const [manage] = electron.windows;
  expect(manage?.show).toHaveBeenCalledOnce();
  await windows.show("main");
  electron.parts.app.emit("second-instance");
  expect(manage?.show).toHaveBeenCalledOnce();
  expect(electron.windows[1]?.show).toHaveBeenCalledOnce();
});

test.each([
  ["the main window", "main", { width: 1280, height: 800 }],
  ["Manage Workspaces", "manage", { width: 820, height: 540 }],
] as const)(
  "a normal start opens %s in front, where the system puts it",
  async (_, page, size) => {
    const windows = await start(page);
    const [window] = electron.windows;
    expect(window?.options).toMatchObject({ show: true, ...size });
    expect(window?.options).not.toHaveProperty("x");
    expect(window?.options).not.toHaveProperty("y");
    await windows.show(page);
    expect(window?.show).toHaveBeenCalledOnce();
    expect(electron.parts.app.focus).toHaveBeenCalledWith({ steal: true });
  },
);

function startWindowless() {
  electron.parts.app.commandLine.hasSwitch.mockImplementation(
    (name) => name === "windowless",
  );
}

test("a windowless app shows no window, however it is asked", async () => {
  startWindowless();
  const windows = await start();
  await windows.show("manage");
  expect(electron.windows).toHaveLength(2);
  for (const window of electron.windows) {
    window.isMinimized.mockReturnValue(true);
  }
  await windows.show("main");
  await windows.show("manage", "folder");
  electron.parts.app.emit("second-instance");
  for (const window of electron.windows) {
    expect(window.options.show).toBe(false);
    expect(window.show).not.toHaveBeenCalled();
    expect(window.restore).not.toHaveBeenCalled();
  }
  expect(electron.windows[1]?.loadFile).toHaveBeenCalledTimes(2);
  expect(electron.parts.app.focus).not.toHaveBeenCalled();
});

test("a windowless app refuses to ask for a folder", async () => {
  startWindowless();
  const given = await runMain(Promise.resolve());
  const add = await addingTo(given);
  await expect(add()).rejects.toThrow("Start it without --windowless");
  expect(electron.parts.dialog.showOpenDialog).not.toHaveBeenCalled();
});

/** The main page's window, with a workspace open in it. */
async function mainWindow(given: Awaited<ReturnType<typeof runMain>>) {
  const { id } = await given["workspace.create"]({ name: "One" });
  await given["workspace.open"]({ workspace: id });
  return electron.windows.at(-1);
}

const pickedProgram = () =>
  readFile(join(root, "settings.json"), "utf8").catch(() => null);

test("a windowless app refuses to ask for a program", async () => {
  startWindowless();
  const given = await runMain(Promise.resolve());
  await mainWindow(given);
  await expect(given["servers.pick"]({})).rejects.toThrow(
    "can't ask for a program without showing a window",
  );
  expect(electron.parts.dialog.showOpenDialog).not.toHaveBeenCalled();
});

const ADDRESS = "https://elsewhere.example/a?b#c";

/** Sends the program's own messages, as the page does. */
async function runMainToBrowse() {
  const given = await runMain(Promise.resolve());
  // The program's own copy, whose failures it knows as such.
  const { dispatch } = await import("../desktop/dispatch.ts");
  return (address: string) => dispatch(given, "web.open", { address });
}

test("an https address opens once in the user's browser", async () => {
  const browse = await runMainToBrowse();
  const { openExternal } = electron.parts.shell;
  expect(await browse(ADDRESS)).toEqual({
    ok: true,
    value: undefined,
  });
  expect(openExternal).toHaveBeenCalledExactlyOnceWith(ADDRESS);
});

test.each([
  "http://elsewhere.example/",
  "HTTPS://elsewhere.example/",
  "https://elsewhere.example",
  "https://name@elsewhere.example/",
  "https://name:word@elsewhere.example/",
  "https://\u0430.example/",
  "https://elsewhere.example/\n",
  "https://",
  "file:///etc/hosts",
  "javascript:alert(1)",
  "java\tscript:alert(1)",
  "data:text/html,x",
  "vscode://file/x",
  "/bin/sh",
  "",
])(
  "the browser isn't opened for %j, whatever the page checked",
  async (address) => {
    const browse = await runMainToBrowse();
    expect(await browse(address)).toMatchObject({
      ok: false,
      error: { category: "validation" },
    });
    expect(electron.parts.shell.openExternal).not.toHaveBeenCalled();
  },
);

test("only an address up to the limit's length opens", async () => {
  const browse = await runMainToBrowse();
  const opens = async (length: number) => {
    const reply = await browse(
      "https://elsewhere.example/".padEnd(length, "x"),
    );
    return reply.ok;
  };
  expect(await opens(MOST_ADDRESS - 1)).toBe(true);
  expect(await opens(MOST_ADDRESS)).toBe(true);
  expect(await opens(MOST_ADDRESS + 1)).toBe(false);
});

test("a browser that doesn't open is said, with the address", async () => {
  const browse = await runMainToBrowse();
  electron.parts.shell.openExternal.mockRejectedValueOnce(new Error("no app"));
  expect(await browse(ADDRESS)).toEqual({
    ok: false,
    error: {
      category: "unavailable",
      message: expect.stringMatching(/Error: no app.*https:\/\/elsewhere/s),
    },
  });
});

test("a browser that doesn't answer isn't waited for without end", async () => {
  const { shell } = electron.parts;
  shell.openExternal.mockReturnValue(new Promise(() => {}));
  vi.stubGlobal("setTimeout", (act: () => void) => void queueMicrotask(act));
  onTestFinished(() => void vi.unstubAllGlobals());
  const browse = await runMainToBrowse();
  expect(await browse(ADDRESS)).toMatchObject({
    ok: false,
    error: { message: expect.stringContaining("didn't answer") },
  });
});

test("a windowless app refuses to open the browser", async () => {
  startWindowless();
  const given = await runMain(Promise.resolve());
  await expect(given["web.open"]({ address: ADDRESS })).rejects.toThrow(
    "Start it without --windowless",
  );
  expect(electron.parts.shell.openExternal).not.toHaveBeenCalled();
});

test("a program is picked in the main window, also as a symbolic link", async () => {
  const given = await runMain(Promise.resolve());
  const window = await mainWindow(given);
  const { showOpenDialog } = electron.parts.dialog;
  showOpenDialog.mockResolvedValueOnce({ filePaths: [] });
  await given["servers.pick"]({});
  expect(await pickedProgram()).toBe(null);
  showOpenDialog.mockResolvedValueOnce({ filePaths: ["/bin/ra"] });
  await given["servers.pick"]({});
  expect(showOpenDialog).toHaveBeenLastCalledWith(window, {
    properties: ["openFile", "showHiddenFiles", "noResolveAliases"],
  });
  expect(await pickedProgram()).toContain('"/bin/ra"');
});

test("a program the picker names as the window closes isn't taken", async () => {
  const given = await runMain(Promise.resolve());
  const window = await mainWindow(given);
  electron.parts.dialog.showOpenDialog.mockImplementationOnce(async () => {
    window?.close();
    return { filePaths: ["/bin/ra"] };
  });
  await given["servers.pick"]({});
  expect(await pickedProgram()).toBe(null);
});

const never = new AbortController().signal;

test("a stuck save is asked about in front, and waiting is the safe answer", async () => {
  const windows = await start();
  const { showMessageBox } = electron.parts.dialog;
  const { signal } = new AbortController();
  const paths = ["/data/a.json", "/data/b.json"];
  expect(await windows.askAboutSave(paths, signal)).toBe("wait");
  const [asker] = electron.askers;
  expect(showMessageBox).toHaveBeenCalledExactlyOnceWith(asker, {
    type: "warning",
    message: "The last change isn't saved yet",
    detail:
      "Still being written:\n/data/a.json\n/data/b.json\n\nA network volume or a disk may not answer: connect it again and keep waiting, and the app quits once the save is done. If you quit now, every change that isn't saved yet is lost, and what was saved before stays.",
    buttons: ["Keep waiting", "Quit without the last change"],
    defaultId: 0,
    cancelId: 0,
    signal,
  });
  expect(electron.parts.app.focus).toHaveBeenCalledWith({ steal: true });
  expect(asker?.destroy).toHaveBeenCalledAfter(showMessageBox);
  showMessageBox.mockResolvedValueOnce({ response: 1 });
  expect(await windows.askAboutSave(paths, signal)).toBe("quit");
});

test("Command-Q leaves the question about a stuck save open", async () => {
  const windows = await start();
  const box = Promise.withResolvers<{ response: number }>();
  electron.parts.dialog.showMessageBox.mockReturnValueOnce(box.promise);
  const asked = windows.askAboutSave(["/data/a.json"], never);
  const [asker] = electron.askers;
  expect(asker?.options).toMatchObject({
    frame: false,
    transparent: true,
    closable: false,
  });
  const preventDefault = vi.fn();
  asker?.emit("close", { preventDefault });
  expect(preventDefault).toHaveBeenCalledOnce();
  expect(asker?.destroy).not.toHaveBeenCalled();
  box.resolve({ response: 0 });
  await asked;
  expect(asker?.destroy).toHaveBeenCalledOnce();
});

test("a stuck save is asked about once at a time, whoever asks", async () => {
  const windows = await start();
  const { showMessageBox } = electron.parts.dialog;
  showMessageBox.mockResolvedValueOnce({ response: 1 });
  const ask = () => windows.askAboutSave(["/data/a.json"], never);
  expect(await Promise.all([ask(), ask()])).toEqual(["quit", "quit"]);
  expect(electron.askers).toHaveLength(1);
  expect(await ask()).toBe("wait");
  expect(electron.askers).toHaveLength(2);
});

test("a question that can't be shown leaves no window, and can be asked again", async () => {
  const windows = await start();
  const { showMessageBox } = electron.parts.dialog;
  showMessageBox.mockRejectedValueOnce(new Error("no box"));
  const ask = () => windows.askAboutSave(["/data/a.json"], never);
  await expect(ask()).rejects.toThrow("no box");
  expect(electron.askers[0]?.destroy).toHaveBeenCalledOnce();
  expect(await ask()).toBe("wait");
});

test("a windowless app only logs a stuck save, and goes on waiting", async () => {
  startWindowless();
  const windows = await start();
  const said = vi.spyOn(console, "error").mockReturnValue();
  onTestFinished(() => said.mockRestore());
  expect(await windows.askAboutSave(["/data/a.json"], never)).toBe("wait");
  expect(said).toHaveBeenCalledExactlyOnceWith(
    expect.stringMatching(/^The last change isn't saved yet\n.*\n\/data\/a/),
  );
  expect(electron.askers).toEqual([]);
  expect(electron.parts.dialog.showMessageBox).not.toHaveBeenCalled();
  expect(electron.parts.app.focus).not.toHaveBeenCalled();
});

test("a second copy started before the window exists changes nothing", async () => {
  const { app } = electron.parts;
  const ready = Promise.withResolvers<void>();
  app.whenReady.mockReturnValue(ready.promise);
  const started = start();
  expect(app.emit("second-instance")).toBe(true);
  expect(app.focus).not.toHaveBeenCalled();
  ready.resolve();
  await started;
  expect(electron.windows).toHaveLength(1);
});

const appFrame = { parent: null, url: pageUrl };

test("the app's page gets an answer to its request", async () => {
  await start();
  const event = { senderFrame: appFrame };
  expect(await electron.call("request", event, "workspace.list", {})).toEqual(
    recorded["workspace.list"]({}),
  );
  expect(
    await electron.call("request", event, "workspace.destroy", {}),
  ).toMatchObject({ ok: false, error: { category: "validation" } });
});

const ofMain = [
  "build.cancel",
  "build.list",
  "build.start",
  "files.gone",
  "files.image",
  "files.list",
  "files.read",
  "navigation.declaration",
  "navigation.hover",
  "libraries.list",
  "links.list",
  "model.read",
  "names.cancel",
  "names.search",
  "servers.keep",
  "servers.pick",
  "servers.restart",
  "usages.cancel",
  "usages.find",
  "view.read",
  "view.save",
  "web.open",
  "workspace.addLibrary",
  "workspace.manage",
  "workspace.switch",
  "workspace.trust",
];
const ofManage = [
  "workspace.create",
  "workspace.add",
  "workspace.locate",
  "workspace.open",
  "workspace.remove",
  "workspace.rename",
  "workspace.drop",
];
const ofBoth = ["menu.show", "workspace.list"];

test.each([
  ["the main page", pageUrl, [...ofMain, ...ofBoth]],
  ["the page of Manage Workspaces", manageUrl, [...ofManage, ...ofBoth]],
  ["that page at a folder", `${manageUrl}#folder`, [...ofManage, ...ofBoth]],
])("%s may ask for what it shows or does only", async (_, url, allowed) => {
  await start();
  expect([...ofMain, ...ofManage, ...ofBoth].sort()).toEqual(
    Object.keys(requests).sort(),
  );
  const event = { senderFrame: { parent: null, url } };
  const answered = [];
  for (const name of Object.keys(requests)) {
    const reply = (await electron.call("request", event, name, {})) as {
      error?: HostError;
    };
    if (!reply.error?.message.includes(`may not ask for ${name}`)) {
      answered.push(name);
    }
  }
  expect(answered.sort()).toEqual(allowed.sort());
});

test.each([
  ["no frame", null],
  ["a frame inside the page", { ...appFrame, parent: appFrame }],
  ["another page", { ...appFrame, url: "https://example.com/" }],
  [
    "another file of the app",
    { ...appFrame, url: new URL("other.html", pageUrl).href },
  ],
])("a request from %s is refused", async (_, senderFrame) => {
  await start();
  const reply = await electron.call(
    "request",
    { senderFrame },
    "workspace.list",
    {},
  );
  const error: HostError = {
    category: "validation",
    message: expect.stringContaining("workspace.list"),
  };
  expect(reply).toEqual({ ok: false, error });
});

test("the preload script exposes request and on, and nothing else", async () => {
  const exposed: Record<string, Host> = {};
  const ipcRenderer = Object.assign(new EventEmitter(), {
    invoke: vi.fn(async () => "answered"),
  });
  const contextBridge = {
    exposeInMainWorld: (name: string, value: Host) => {
      exposed[name] = value;
    },
  };
  vi.doMock("electron", () => ({ contextBridge, ipcRenderer }));
  await import("../desktop/preload.ts");
  expect(Object.keys(exposed)).toEqual(["host"]);
  const host = exposed.host as Host;
  expect(Object.keys(host).sort()).toEqual(["on", "request"]);

  expect(await host.request("workspace.list", {})).toBe("answered");
  expect(ipcRenderer.invoke).toHaveBeenCalledWith(
    "request",
    "workspace.list",
    {},
  );

  const open = () => host.request("web.open", { address: ADDRESS });
  const userActivation = { isActive: false };
  vi.stubGlobal("navigator", { userActivation });
  onTestFinished(() => void vi.unstubAllGlobals());
  expect(await open()).toMatchObject({
    ok: false,
    error: { category: "validation", message: expect.stringMatching(/click/) },
  });
  expect(ipcRenderer.invoke).toHaveBeenCalledOnce();
  userActivation.isActive = true;
  expect(await open()).toBe("answered");

  const heard = vi.fn();
  const stop = host.on("files.changed", heard);
  const payload = { repository: "any", paths: ["a.py"] };
  ipcRenderer.emit("event", { sender: "hidden" }, "files.changed", payload);
  ipcRenderer.emit("event", { sender: "hidden" }, "other", payload);
  expect(stop()).toBeUndefined();
  ipcRenderer.emit("event", { sender: "hidden" }, "files.changed", payload);
  expect(heard.mock.calls).toEqual([[payload]]);
});

async function runMain(started: Promise<void>) {
  return (await runMainToShow(started)).given;
}

async function runMainToShow(started = Promise.resolve()) {
  const startShell = vi.fn((..._given: unknown[]) => started);
  vi.doMock("electron", () => electron.parts);
  vi.doMock("../desktop/shell.ts", () => ({ startShell }));
  await import("../desktop/main.ts");
  const [, , given, showFirst] = startShell.mock.calls[0] ?? [];
  return {
    given: given as Handlers,
    showFirst: showFirst as () => Promise<void>,
  };
}

/** Adds a folder to a new workspace, each time, from Manage Workspaces. */
async function addingTo(given: Handlers) {
  const { id } = await given["workspace.create"]({ name: "One" });
  await given["workspace.manage"]({});
  return () => given["workspace.add"]({ workspace: id });
}

test("the program answers from its data folder and the folder picked", async () => {
  const given = await runMain(Promise.resolve());
  expect(electron.parts.app.getPath).toHaveBeenCalledWith("userData");
  expect(Object.keys(given).sort()).toEqual(Object.keys(requests).sort());
  const workspace = "6f0f2f0e-55a5-4c0e-9a55-0f7e35a1c003";
  await given["workspace.manage"]({});
  const [window] = electron.windows;
  await expect(given["workspace.add"]({ workspace })).rejects.toThrow();
  expect(electron.parts.dialog.showOpenDialog).toHaveBeenCalledWith(window, {
    properties: ["openDirectory"],
  });
  electron.parts.dialog.showOpenDialog.mockResolvedValue({ filePaths: [] });
  expect(await given["workspace.add"]({ workspace })).toBeNull();
});

test.each([
  ["a folder picked is added", false],
  ["a folder the picker names as the window closes is not added", true],
])("%s", async (_, closes) => {
  const folder = await realpath(await mkdtemp(join(root, "picked-")));
  const given = await runMain(Promise.resolve());
  const { id } = await given["workspace.create"]({ name: "One" });
  await given["workspace.manage"]({});
  const [window] = electron.windows;
  electron.parts.dialog.showOpenDialog.mockImplementation(async () => {
    if (closes) window?.close();
    return { filePaths: [folder] };
  });
  const added = await given["workspace.add"]({ workspace: id });
  expect(added?.path).toBe(closes ? undefined : folder);
  const { found } = await given["workspace.list"]({});
  expect(found[0]?.repositories).toEqual(added ? [added] : []);
});

test("the window hears of changes until the program quits", async () => {
  vi.stubEnv("SHELL", "/usr/bin/false");
  const folder = await realpath(await mkdtemp(join(root, "picked-")));
  electron.parts.dialog.showOpenDialog.mockResolvedValue({
    filePaths: [folder],
  });
  const given = await runMain(Promise.resolve());
  await given["workspace.manage"]({});
  const send = electron.windows[0]?.webContents.send;
  const { id } = await given["workspace.create"]({ name: "One" });
  const added = await given["workspace.add"]({ workspace: id });
  const repository = String(added?.id);
  await given["files.list"]({ repository });
  const focus = () => electron.parts.app.emit("browser-window-focus");
  focus();
  await vi.waitFor(
    () =>
      expect(send).toHaveBeenCalledWith("event", "files.changed", {
        repository,
        paths: [""],
      }),
    SYSTEM_WAIT,
  );

  const { run } = await import("../desktop/programs.ts");
  const program = run("/bin/sleep", ["60"], {
    cwd: folder,
    timeoutMs: 5_000,
  });
  const ended = expect(program).rejects.toThrow("SIGKILL");
  await pause(200);
  const exit = vi.spyOn(process, "reallyExit").mockReturnValue();
  onTestFinished(() => exit.mockRestore());
  electron.parts.app.emit("quit", {}, 0);
  await ended;
  send?.mockClear();
  focus();
  await pause(300);
  expect(send).not.toHaveBeenCalled();
});

test("a picker that fails says so, and can be asked again", async () => {
  const given = await runMain(Promise.resolve());
  const picked = electron.parts.dialog.showOpenDialog;
  picked.mockRejectedValueOnce(new Error("no picker"));
  const add = await addingTo(given);
  await expect(add()).rejects.toThrow("no picker");
  picked.mockResolvedValue({ filePaths: [await realpath(root)] });
  expect(await add()).toMatchObject({ path: await realpath(root) });
});

test("a program that can't start says why and exits", async () => {
  await runMain(Promise.reject(new Error("no page")));
  await expectBox(
    "Error: no page\nStart the app again; if it fails again, reinstall it.",
  );
});

test("a failure that says how to fix it is shown as it is", async () => {
  const { Failure } = await import("../desktop/failure.ts");
  const message = "No access. Allow it.";
  await runMain(
    Promise.reject(new Failure({ category: "unavailable", message })),
  );
  await expectBox(message);
});

test("a quit and a failed start ask about a stuck save in the app's box", async () => {
  const quitWithoutDisk = vi.fn<typeof Quit.quitWithoutDisk>();
  const exitWithoutDisk = vi.fn<typeof Quit.exitWithoutDisk>(async () => {});
  vi.doMock("../desktop/quit.ts", () => ({ quitWithoutDisk, exitWithoutDisk }));
  onTestFinished(() => vi.doUnmock("../desktop/quit.ts"));
  const start = Promise.withResolvers<void>();
  await runMain(start.promise);
  start.reject(new Error("no page"));
  await vi.waitFor(
    () => expect(exitWithoutDisk).toHaveBeenCalledOnce(),
    SYSTEM_WAIT,
  );
  const { signal } = new AbortController();
  for (const ending of [quitWithoutDisk, exitWithoutDisk]) {
    const path = `/data/${ending === quitWithoutDisk ? "quit" : "exit"}.json`;
    electron.parts.dialog.showMessageBox.mockResolvedValueOnce({ response: 1 });
    expect(await ending.mock.calls[0]?.[2]([path], signal)).toBe("quit");
    expect(electron.parts.dialog.showMessageBox).toHaveBeenLastCalledWith(
      electron.askers.at(-1),
      expect.objectContaining({
        detail: expect.stringContaining(path),
        signal,
      }),
    );
  }
});

async function expectBox(shown: string) {
  await vi.waitFor(
    () => expect(electron.parts.app.exit).toHaveBeenCalled(),
    SYSTEM_WAIT,
  );
  expect(electron.parts.dialog.showErrorBox).toHaveBeenCalledWith(
    "Mental can't start",
    shown,
  );
  expect(electron.parts.app.exit).toHaveBeenCalledWith(1);
}

const bounds = { x: 50, y: 60, width: 900, height: 700 };
const usual = { format: 1, bounds, mode: "normal", zoomLevel: 0 };
const statePath = () => join(root, "main-window.json");
const savedState = async () =>
  JSON.parse(await readFile(statePath(), "utf8").catch(() => "null"));

const saved = () => expect.poll(isWriting, SYSTEM_WAIT).toBe(false);

/** Gives what makes the app's timers run on from here, at once. */
function passTime() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => void vi.useRealTimers());
  return (ms: number) => vi.advanceTimersByTimeAsync(ms);
}

/** Starts the app with a main window that was left as `state` says. */
async function startWith(state: object | string, page: PageName = "main") {
  const text = typeof state === "string" ? state : JSON.stringify(state);
  await writeFile(statePath(), text);
  const windows = new AppWindows(electron.parts as unknown as WindowParts);
  await windows.readState();
  await windows.show(page);
  return {
    windows,
    window: electron.windows[0] as (typeof electron.windows)[0],
  };
}

test("the main window opens where it was, and Manage Workspaces as always", async () => {
  const { windows, window } = await startWith(usual);
  expect(window?.options).toMatchObject({ ...bounds, show: true });
  expect(window?.maximize).not.toHaveBeenCalled();
  expect(window?.setFullScreen).not.toHaveBeenCalled();
  await windows.show("manage");
  const manage = electron.windows[1]?.options;
  expect(manage).toMatchObject({ width: 820, height: 540, show: true });
  expect(manage).not.toHaveProperty("x");
});

test("a main window whose display is gone opens on another, below its menu bar", async () => {
  const far = { ...bounds, x: -3000, y: 10 };
  const { window, windows } = await startWith({ ...usual, bounds: far });
  expect(window?.options).toMatchObject({ ...bounds, x: 0, y: workArea.y });
  windows.close("main");
  await saved();
  expect((await savedState()).bounds, "it can come back").toEqual(far);
});

test("a maximized window is maximized before it shows", async () => {
  const { window } = await startWith({ ...usual, mode: "maximized" });
  expect(window?.options).toMatchObject({ ...bounds, show: false });
  expect(window?.maximize).toHaveBeenCalledOnce();
  expect(window?.maximize).toHaveBeenCalledBefore(window?.show as never);
  expect(window?.setFullScreen).not.toHaveBeenCalled();
});

test("a full-screen window enters full screen once it shows", async () => {
  const { window } = await startWith({ ...usual, mode: "full-screen" });
  expect(window?.options).toMatchObject({ ...bounds, show: true });
  expect(window?.setFullScreen).toHaveBeenCalledExactlyOnceWith(true);
  expect(window?.maximize).not.toHaveBeenCalled();
});

test.each(["normal", "maximized", "full-screen"])(
  "a windowless app shows nothing of a %s window, and keeps that it was so",
  async (mode) => {
    startWindowless();
    const { windows, window } = await startWith({ ...usual, mode });
    expect(window?.options).toMatchObject({ ...bounds, show: false });
    window?.getBounds.mockReturnValue({ ...bounds, width: 1000 });
    window?.emit("resize");
    windows.close("main");
    await saved();
    expect(window?.show).not.toHaveBeenCalled();
    expect(window?.maximize).not.toHaveBeenCalled();
    expect(window?.setFullScreen).not.toHaveBeenCalled();
    expect(await savedState()).toEqual({
      ...usual,
      bounds: { ...bounds, width: 1000 },
      mode,
    });
  },
);

test.each([
  ["resize", "normal", "normal"],
  ["move", "normal", "normal"],
  ["unmaximize", "maximized", "normal"],
  ["restore", "maximized", "normal"],
  ["leave-full-screen", "full-screen", "normal"],
  ["maximize", "normal", "maximized"],
  ["enter-full-screen", "normal", "full-screen"],
])("%s alone is saved within a second", async (event, mode, changedTo) => {
  const { window } = await startWith({ ...usual, mode });
  const pass = passTime();
  const moved = { ...bounds, x: 70 };
  window?.getBounds.mockReturnValue(moved);
  window?.isMaximized.mockReturnValue(changedTo === "maximized");
  window?.isFullScreen.mockReturnValue(changedTo === "full-screen");
  window?.emit(event);
  await pass(1_000);
  await saved();
  expect(await savedState()).toEqual({
    ...usual,
    bounds: changedTo === "normal" ? moved : bounds,
    mode: changedTo,
  });
  expect(window?.webContents.send, "no problem to list").not.toHaveBeenCalled();
});

test("the frames of an animation aren't taken for the window's own size", async () => {
  const { window, windows } = await startWith(usual);
  const pass = passTime();
  for (const width of [1100, 1300, 1500]) {
    window?.getBounds.mockReturnValue({ ...bounds, width });
    window?.emit("resize");
    await pass(100);
  }
  window?.isMaximized.mockReturnValue(true);
  window?.emit("maximize");
  windows.close("main");
  await saved();
  expect(await savedState()).toEqual({ ...usual, mode: "maximized" });
});

test.each([
  ["maximize", "isMaximized", "maximized"],
  ["enter-full-screen", "isFullScreen", "full-screen"],
] as const)("%s keeps the size it goes back to", async (event, is, mode) => {
  const { window, windows } = await startWith(usual);
  window?.[is].mockReturnValue(true);
  window?.getBounds.mockReturnValue({ x: 0, y: 0, width: 1728, height: 1117 });
  window?.emit(event);
  windows.close("main");
  await saved();
  expect(await savedState()).toEqual({ ...usual, mode });
});

test("a window closed while it is minimized comes back as it was before", async () => {
  const { window, windows } = await startWith({ ...usual, mode: "maximized" });
  window?.isMinimized.mockReturnValue(true);
  window?.getBounds.mockReturnValue({ x: 0, y: 0, width: 1, height: 1 });
  window?.emit("minimize");
  pressInView("Zoom In");
  windows.close("main");
  await saved();
  expect(await savedState()).toEqual({
    ...usual,
    mode: "maximized",
    zoomLevel: 0.5,
  });
});

test("a closing window's last events change nothing", async () => {
  const { window, windows } = await startWith({
    ...usual,
    mode: "full-screen",
  });
  const pass = passTime();
  window?.isFullScreen.mockReturnValue(true);
  window?.emit("resize");
  windows.close("main");
  window?.isFullScreen.mockReturnValue(false);
  window?.emit("leave-full-screen");
  window?.emit("resize");
  await pass(SAVE_DELAY_MS + 400);
  await saved();
  expect(await savedState()).toEqual({ ...usual, mode: "full-screen" });
});

test("a window destroyed as it changes is asked nothing more", async () => {
  const { window, windows } = await startWith(usual);
  const pass = passTime();
  window?.emit("resize");
  windows.destroyAll();
  window?.getBounds.mockClear();
  await pass(400);
  expect(window?.getBounds).not.toHaveBeenCalled();
});

test("a main window opened again is where it was closed", async () => {
  const { window, windows } = await startWith(usual);
  await windows.show("manage");
  window?.getBounds.mockReturnValue({ ...bounds, x: 70 });
  window?.emit("move");
  windows.close("main");
  await windows.show("main");
  expect(electron.windows[2]?.options).toMatchObject({ ...bounds, x: 70 });
});

/** What an item of the View menu does. */
function pressInView(label: string) {
  const shown = electron.parts.Menu.setApplicationMenu.mock.lastCall?.[0];
  const view = shown?.find((each) => each.label === "View");
  const items = (view?.submenu ?? []) as MenuItem[];
  const item = items.find((each) => each.label === label);
  item?.click?.({} as never, undefined, {} as never);
}

test("a zoom is that of both windows, now and at the next start", async () => {
  const { windows, window } = await startWith({ ...usual, zoomLevel: 1 });
  await windows.show("manage");
  const manage = electron.windows[1];
  for (const each of [window, manage]) {
    expect(each?.webContents.setZoomMode).toHaveBeenCalledExactlyOnceWith(
      "isolated",
    );
    expect(each?.webContents.setZoomMode).toHaveBeenCalledBefore(
      each?.loadFile as never,
    );
    each?.webContents.emit("did-navigate");
    expect(each?.webContents.setZoomLevel).toHaveBeenLastCalledWith(1);
  }
  const levels = [];
  for (const label of ["Zoom In", "Zoom Out", "Zoom Out", "Actual Size"]) {
    pressInView(label);
    const level = window?.webContents.setZoomLevel.mock.lastCall;
    expect(manage?.webContents.setZoomLevel.mock.lastCall).toEqual(level);
    levels.push(...(level ?? []));
  }
  expect(levels).toEqual([1.5, 1, 0.5, 0]);
  pressInView("Zoom In");
  windows.close("main");
  await saved();
  expect(await savedState()).toEqual({ ...usual, zoomLevel: 0.5 });
});

test("a zoom goes no further than Electron's, and comes back by whole steps", async () => {
  const { window } = await startWith({ ...usual, zoomLevel: 8.5 });
  pressInView("Zoom In");
  pressInView("Zoom In");
  pressInView("Zoom Out");
  expect(window?.webContents.setZoomLevel.mock.calls).toEqual([
    [ZOOM.highest],
    [ZOOM.highest],
    [ZOOM.highest - 0.5],
  ]);
});

test("a zoom of Manage Workspaces alone is saved as it closes, without a place", async () => {
  const windows = await start("manage");
  pressInView("Zoom In");
  windows.close("manage");
  await saved();
  expect(await savedState()).toEqual({
    ...usual,
    bounds: null,
    zoomLevel: 0.5,
  });
  const again = new AppWindows(electron.parts as unknown as WindowParts);
  await again.readState();
  await again.show("main");
  const { options } = electron.windows[1] ?? {};
  expect(options).toMatchObject({ width: 1280, height: 800 });
  expect(options).not.toHaveProperty("x");
});

test("a zoom while no window is open is being written before a quit looks", async () => {
  const { windows } = await startWith(usual);
  windows.close("main");
  expect(isWriting()).toBe(false);
  pressInView("Zoom In");
  expect(isWriting()).toBe(true);
  await saved();
  expect(await savedState()).toEqual({ ...usual, zoomLevel: 0.5 });
});

test("a state that can't be read opens the usual window, and the page says why", async () => {
  const { windows, window } = await startWith("{");
  expect(window?.options).toMatchObject({ width: 1280, height: 800 });
  expect(window?.options).not.toHaveProperty("x");
  expect(windows.problems()).toEqual([
    { category: "validation", message: expect.stringContaining(statePath()) },
  ]);
  windows.close("main");
  await saved();
  expect(await readFile(statePath(), "utf8"), "nothing changed").toBe("{");

  await windows.show("main");
  pressInView("Zoom In");
  windows.close("main");
  await saved();
  expect(windows.problems()).toEqual([]);
  expect(await savedState()).toMatchObject({ zoomLevel: 0.5 });
});

test("a save that fails is said once, in the page and in the log", async () => {
  const said = vi.spyOn(console, "error").mockReturnValue();
  onTestFinished(() => said.mockRestore());
  const { windows, window } = await startWith(usual);
  const send = window?.webContents.send;
  await rm(statePath());
  await mkdir(statePath());
  const pass = passTime();
  const zoomAndSave = async () => {
    pressInView("Zoom In");
    await pass(SAVE_DELAY_MS);
    await saved();
  };
  await zoomAndSave();
  await zoomAndSave();
  const changed = ["event", "workspace.changed", { dropped: [], located: [] }];
  expect(send?.mock.calls).toEqual([changed]);
  const [problem] = windows.problems();
  expect(problem?.message).toContain(`${statePath()} is a folder`);
  expect(said).toHaveBeenCalledExactlyOnceWith(problem?.message);

  await rm(statePath(), { recursive: true });
  await zoomAndSave();
  expect(windows.problems()).toEqual([]);
  expect(send?.mock.calls).toEqual([changed, changed]);
  expect(await savedState()).toEqual({ ...usual, zoomLevel: 1.5 });
});

test("the start clears up what killed writes left, once no other copy runs", async () => {
  const id = "6f0f2f0e-55a5-4c0e-9a55-0f7e35a1c001";
  const folders = ["workspaces", "builds", "view-states"];
  for (const folder of folders) await mkdir(join(root, folder));
  const left = ["", ...folders].map((folder) =>
    join(root, folder, `a.json.${id}.tmp`),
  );
  for (const path of left) await writeFile(path, "");
  const { showFirst } = await runMainToShow();
  const isThere = (path: string) =>
    readFile(path).then(
      () => true,
      () => false,
    );
  const areThere = () => Promise.all(left.map(isThere));
  expect(await areThere(), "before the lock").toEqual(left.map(() => true));
  await showFirst();
  await expect.poll(areThere, SYSTEM_WAIT).toEqual(left.map(() => false));
});

test("the start reads the window's state and lists its problem", async () => {
  await writeFile(statePath(), "{");
  const { given, showFirst } = await runMainToShow();
  await showFirst();
  expect(electron.windows).toHaveLength(1);
  const { problems } = await given["workspace.list"]({});
  expect(problems.map(({ message }) => message)).toEqual([
    expect.stringContaining(statePath()),
  ]);
});
