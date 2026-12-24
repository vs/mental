import assert from "node:assert/strict";
import { app, BrowserWindow, dialog, ipcMain, session } from "electron";
import { Failure } from "./failure.ts";
import { startShell } from "./shell.ts";
import { WorkspaceStore, workspaceHandlers } from "./workspaces.ts";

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

// Electron gets ready only once this file has run, so nothing awaits here.
startShell(
  { app, BrowserWindow, ipcMain, session },
  workspaceHandlers(store, pickFolder),
).catch((error: unknown) => {
  dialog.showErrorBox(
    "Mental can't start",
    error instanceof Failure
      ? error.message
      : `${error}\nStart the app again; if it fails again, reinstall it.`,
  );
  app.exit(1);
});
