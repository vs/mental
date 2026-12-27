import {
  app,
  BaseWindow,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  session,
} from "electron";
import { Failure } from "./failure.ts";
import { endFollowing, reportAllAsChanged } from "./files/follow.ts";
import { desktopHandlers } from "./handlers.ts";
import { endPrograms } from "./programs.ts";
import { type AskWhenStuck, exitWithoutDisk, quitWithoutDisk } from "./quit.ts";
import { startShell } from "./shell.ts";
import { AppWindows } from "./windows.ts";
import { WorkspaceStore } from "./workspaces.ts";

const windows = new AppWindows({
  app,
  BaseWindow,
  BrowserWindow,
  Menu,
  dialog,
});
const { handlers, showFirst, stop } = desktopHandlers(
  new WorkspaceStore(app.getPath("userData")),
  windows,
);

// While other programs write a lot, macOS reports some changes minutes late or
// never, so what the user comes back to is read again.
app.on("browser-window-focus", reportAllAsChanged);
const stopWork = () => {
  // First, or the builds would seem to have failed.
  const stopped = stop();
  endPrograms();
  endFollowing();
  return stopped;
};
const askWhenStuck: AskWhenStuck = (paths, signal) =>
  windows.askAboutSave(paths, signal);
quitWithoutDisk(app, stopWork, askWhenStuck);

// Electron gets ready only once this file has run, so nothing awaits here.
startShell({ app, ipcMain, session }, windows, handlers, showFirst).catch(
  async (error: unknown) => {
    const reason =
      error instanceof Failure
        ? error.message
        : `${error}\nStart the app again; if it fails again, reinstall it.`;
    dialog.showErrorBox("Mental can't start", reason);
    await exitWithoutDisk(app, stopWork, askWhenStuck);
  },
);
