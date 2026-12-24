import { app, BrowserWindow, dialog, ipcMain, session } from "electron";
import { Failure } from "./failure.ts";
import { startShell } from "./shell.ts";
import { WorkspaceStore, workspaceHandlers } from "./workspaces.ts";

const store = new WorkspaceStore(app.getPath("userData"));

async function pickFolder(): Promise<string | null> {
  const { filePaths } = await dialog.showOpenDialog({
    properties: ["openDirectory"],
  });
  return filePaths[0] ?? null;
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
