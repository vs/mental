import { accessSync, constants, mkdirSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type * as Electron from "electron";
import type { Handlers } from "../host/contract.ts";
import { dispatch } from "./dispatch.ts";
import { Failure } from "./failure.ts";

export type ElectronParts = Pick<
  typeof Electron,
  "app" | "BrowserWindow" | "ipcMain" | "screen" | "session"
>;

const uiFolder = join(import.meta.dirname, "../ui");
const page = join(uiFolder, "index.html");
const windowSize = { width: 1280, height: 800 };

/** With the overlay, the page's `titlebar-area-x` says where they end. */
const buttonsInTopRow = {
  titleBarStyle: "hidden",
  titleBarOverlay: { height: 40 },
  trafficLightPosition: { x: 14, y: 14 },
} as const;

/**
 * Opens the app's window, whose page reaches nothing but `handlers`. A second
 * copy on the same data folder quits, and the first shows its window. Started
 * with `--without-focus`, as tests do, it never takes the focus from another app
 * and opens on the smallest display.
 */
export async function startShell(
  { app, BrowserWindow, ipcMain, screen, session }: ElectronParts,
  handlers: Handlers,
): Promise<void> {
  const quiet = app.commandLine.hasSwitch("without-focus");
  // macOS activates an app that has a place in the Dock when it starts.
  if (quiet) app.dock?.hide();
  prepareDataFolder(app.getPath("userData"));
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  app.on("second-instance", () => {
    const [window] = BrowserWindow.getAllWindows();
    if (!window) return;
    if (window.isMinimized()) window.restore();
    if (quiet) {
      window.showInactive();
      return;
    }
    window.show();
    // macOS keeps another app in front unless the focus is taken from it.
    app.focus({ steal: true });
  });
  app.on("window-all-closed", () => app.quit());
  await app.whenReady();
  confineToOwnFiles(session.defaultSession);
  ipcMain.handle("request", (event, name, params) =>
    isAppPage(event.senderFrame)
      ? dispatch(handlers, String(name), params)
      : refuse(String(name)),
  );
  const window = new BrowserWindow({
    ...(quiet ? placeOnSmallest(screen.getAllDisplays()) : windowSize),
    show: !quiet,
    ...(process.platform === "darwin" && buttonsInTopRow),
    webPreferences: {
      preload: join(import.meta.dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  if (quiet) window.showInactive();
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-frame-navigate", (event) =>
    event.preventDefault(),
  );
  let closing = false;
  window.once("close", () => {
    closing = true;
  });
  await window.loadFile(page).catch((error: unknown) => {
    if (!closing) throw error;
  });
}

function placeOnSmallest(displays: Electron.Display[]): Electron.Rectangle {
  const area = ({ size }: Electron.Display) => size.width * size.height;
  const { workArea } = displays.reduce((smallest, display) =>
    area(display) < area(smallest) ? display : smallest,
  );
  const width = Math.min(windowSize.width, workArea.width);
  const height = Math.min(windowSize.height, workArea.height);
  return {
    x: Math.round(workArea.x + (workArea.width - width) / 2),
    y: Math.round(workArea.y + (workArea.height - height) / 2),
    width,
    height,
  };
}

/** Electron refuses its lock without a reason in a folder it can't write. */
function prepareDataFolder(folder: string): void {
  try {
    mkdirSync(folder, { recursive: true });
    accessSync(folder, constants.W_OK | constants.X_OK);
  } catch (error) {
    throw new Failure({
      category: "unavailable",
      message: `The app's data folder ${folder} can't be written: ${error}. Make it a folder you can write to, then start the app again.`,
    });
  }
}

function confineToOwnFiles(session: Electron.Session): void {
  session.webRequest.onBeforeRequest(({ url }, answer) =>
    answer({ cancel: !filePath(url)?.startsWith(uiFolder + sep) }),
  );
  session.setPermissionRequestHandler((_contents, _permission, answer) =>
    answer(false),
  );
  session.setPermissionCheckHandler(() => false);
}

function isAppPage(frame: Electron.WebFrameMain | null): boolean {
  return frame?.parent === null && filePath(frame.url) === page;
}

function filePath(url: string): string | undefined {
  try {
    return fileURLToPath(url);
  } catch {
    return undefined;
  }
}

function refuse(name: string): Awaited<ReturnType<typeof dispatch>> {
  return {
    ok: false,
    error: {
      category: "validation",
      message: `Only the app's own page can ask for ${name}. Restart the app.`,
    },
  };
}
