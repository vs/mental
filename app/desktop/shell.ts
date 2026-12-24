import { accessSync, constants, mkdirSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type * as Electron from "electron";
import type { Handlers } from "../host/contract.ts";
import { dispatch } from "./dispatch.ts";
import { Failure } from "./failure.ts";

export type ElectronParts = Pick<
  typeof Electron,
  "app" | "BrowserWindow" | "ipcMain" | "session"
>;

const uiFolder = join(import.meta.dirname, "../ui");
const page = join(uiFolder, "index.html");

/**
 * Opens the app's window, whose page reaches nothing but `handlers`. A second
 * copy on the same data folder quits, and the first shows its window.
 */
export async function startShell(
  { app, BrowserWindow, ipcMain, session }: ElectronParts,
  handlers: Handlers,
): Promise<void> {
  prepareDataFolder(app.getPath("userData"));
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  app.on("second-instance", () => {
    const [window] = BrowserWindow.getAllWindows();
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.show();
    // macOS keeps another app in front unless the focus is taken from it.
    app.focus({ steal: true });
  });
  app.on("window-all-closed", () => app.quit());
  await app.whenReady();
  confine(session.defaultSession);
  ipcMain.handle("request", (event, name, params) =>
    isAppPage(event.senderFrame)
      ? dispatch(handlers, String(name), params)
      : refuse(String(name)),
  );
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    titleBarStyle: "hiddenInset",
    webPreferences: {
      preload: join(import.meta.dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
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

/** Leaves the page the app's own files, and no permission. */
function confine(session: Electron.Session): void {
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
