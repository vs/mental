import { app, BrowserWindow, dialog, ipcMain, screen, session } from "electron";
import { Failure } from "./failure.ts";
import { reportAllAsChanged } from "./files/watch.ts";
import { desktopHandlers } from "./handlers.ts";
import { endPrograms } from "./programs.ts";
import { startShell } from "./shell.ts";
import { AppWindows } from "./windows.ts";
import { WorkspaceStore } from "./workspaces.ts";

const windows = new AppWindows({ app, BrowserWindow, dialog, screen });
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
    dialog.showErrorBox(
      "Mental can't start",
      error instanceof Failure
        ? error.message
        : `${error}\nStart the app again; if it fails again, reinstall it.`,
    );
    app.exit(1);
  },
);
