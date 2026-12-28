import {
  app,
  BaseWindow,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  screen,
  session,
  shell,
} from "electron";
import { join } from "node:path";
import { Failure } from "./failure.ts";
import { removeLeftovers } from "./files/atomic.ts";
import { endFollowing, reportAllAsChanged } from "./files/follow.ts";
import { desktopHandlers } from "./handlers.ts";
import { endPrograms } from "./programs.ts";
import { type AskWhenStuck, exitWithoutDisk, quitWithoutDisk } from "./quit.ts";
import { startShell } from "./shell.ts";
import { AppWindows } from "./windows.ts";
import { WorkspaceStore } from "./workspaces.ts";

const dataFolder = app.getPath("userData");
const windows = new AppWindows({
  app,
  BaseWindow,
  BrowserWindow,
  Menu,
  dialog,
  screen,
  shell,
});
const { handlers, showFirst, stop } = desktopHandlers(
  new WorkspaceStore(dataFolder),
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

/** Called once no other copy of the app writes in the data folder. */
const openAsLeft = async () => {
  void clearUp();
  await windows.readState();
  await showFirst();
};

/** One by one: each read that a dead disk holds has a thread of Node's. */
async function clearUp(): Promise<void> {
  for (const folder of ["", "workspaces", "builds", "view-states"]) {
    await removeLeftovers(join(dataFolder, folder));
  }
}

// Electron gets ready only once this file has run, so nothing awaits here.
startShell({ app, ipcMain, session }, windows, handlers, openAsLeft).catch(
  async (error: unknown) => {
    const reason =
      error instanceof Failure
        ? error.message
        : `${error}\nStart the app again; if it fails again, reinstall it.`;
    dialog.showErrorBox("Mental can't start", reason);
    await exitWithoutDisk(app, stopWork, askWhenStuck);
  },
);
