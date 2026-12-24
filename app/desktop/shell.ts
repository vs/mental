import { accessSync, constants, mkdirSync } from "node:fs";
import { sep } from "node:path";
import type * as Electron from "electron";
import type { Handlers } from "../host/contract.ts";
import { dispatch } from "./dispatch.ts";
import { Failure } from "./failure.ts";
import {
  type AppWindows,
  filePath,
  isQuiet,
  mayAsk,
  uiFolder,
} from "./windows.ts";

type ElectronParts = Pick<typeof Electron, "app" | "ipcMain" | "session">;

/**
 * Starts the app, whose pages reach nothing but `handlers`, and opens its first
 * window with `showFirst`. A second copy on the same data folder quits, and the
 * first shows its window. After a failed start the caller ends the app, so that
 * it can say why first.
 */
export async function startShell(
  { app, ipcMain, session }: ElectronParts,
  windows: AppWindows,
  handlers: Handlers,
  showFirst: () => Promise<void>,
): Promise<void> {
  // macOS activates an app that has a place in the Dock when it starts.
  if (isQuiet({ app })) app.dock?.hide();
  prepareDataFolder(app.getPath("userData"));
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  app.on("second-instance", () => windows.showAgain());
  await app.whenReady();
  confineToOwnFiles(session.defaultSession);
  ipcMain.handle("request", (event, name, params) =>
    mayAsk(event.senderFrame, String(name))
      ? dispatch(handlers, String(name), params)
      : refuse(String(name)),
  );
  const started = showFirst();
  app.on("window-all-closed", async () => {
    if (await succeeded(started)) app.quit();
  });
  await started;
}

function succeeded(work: Promise<void>): Promise<boolean> {
  return work.then(
    () => true,
    () => false,
  );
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

function refuse(name: string): Awaited<ReturnType<typeof dispatch>> {
  return {
    ok: false,
    error: {
      category: "validation",
      message: `This page may not ask for ${name}. Restart the app.`,
    },
  };
}
