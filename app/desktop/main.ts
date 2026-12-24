import {
  app,
  BrowserWindow,
  crashReporter,
  dialog,
  ipcMain,
  session,
} from "electron";
import { Failure } from "./failure.ts";
import { reportAllAsChanged } from "./files/watch.ts";
import { desktopHandlers } from "./handlers.ts";
import { endPrograms } from "./programs.ts";
import { startShell } from "./shell.ts";
import { AppWindows, isWindowless } from "./windows.ts";
import { WorkspaceStore } from "./workspaces.ts";

const windowless = isWindowless({ app });
if (windowless) {
  // Electron and macOS open a dialog of their own for an error and a crash.
  process.on("uncaughtException", (error) => {
    console.error(error);
    app.exit(1);
  });
  crashReporter.start({
    uploadToServer: false,
    ignoreSystemCrashHandler: true,
  });
}

const windows = new AppWindows({ app, BrowserWindow, dialog });
const { handlers, showFirst, stop } = desktopHandlers(
  new WorkspaceStore(app.getPath("userData")),
  windows,
);

// While other programs write a lot, macOS reports some changes minutes late or
// never, so what the user comes back to is read again.
app.on("browser-window-focus", reportAllAsChanged);
app.on("quit", () => {
  stop();
  endPrograms();
});

// Electron gets ready only once this file has run, so nothing awaits here.
startShell({ app, ipcMain, session }, windows, handlers, showFirst).catch(
  (error: unknown) => {
    const title = "Mental can't start";
    const reason =
      error instanceof Failure
        ? error.message
        : `${error}\nStart the app again; if it fails again, reinstall it.`;
    if (windowless) console.error(`${title}\n${reason}`);
    else dialog.showErrorBox(title, reason);
    app.exit(1);
  },
);
