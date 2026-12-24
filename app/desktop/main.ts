import assert from "node:assert/strict";
import { app, BrowserWindow, dialog, ipcMain, screen, session } from "electron";
import { Failure } from "./failure.ts";
import { reportAllAsChanged } from "./files/watch.ts";
import { desktopHandlers } from "./handlers.ts";
import { endPrograms } from "./programs.ts";
import { startShell } from "./shell.ts";
import { WorkspaceStore } from "./workspaces.ts";

const store = new WorkspaceStore(app.getPath("userData"));

async function pickFolder(): Promise<string | null> {
  const [window] = BrowserWindow.getAllWindows();
  assert(window, "Only the page in the app's window asks for a folder.");
  let closing = false;
  const noteClose = () => {
    closing = true;
  };
  window.once("close", noteClose);
  const { filePaths } = await dialog
    .showOpenDialog(window, { properties: ["openDirectory"] })
    .finally(() => window.off("close", noteClose));
  // A closing window's picker names the folder it stood on, as if picked.
  return closing ? null : (filePaths[0] ?? null);
}

const { handlers, stop } = desktopHandlers(
  store,
  pickFolder,
  (event, payload) => {
    for (const { webContents } of BrowserWindow.getAllWindows()) {
      webContents.send("event", event, payload);
    }
  },
);

// While other programs write a lot, macOS reports some changes minutes late or
// never, so what the user comes back to is read again.
app.on("browser-window-focus", reportAllAsChanged);
app.on("quit", () => {
  stop();
  endPrograms();
});

// Electron gets ready only once this file has run, so nothing awaits here.
startShell({ app, BrowserWindow, ipcMain, screen, session }, handlers).catch(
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
