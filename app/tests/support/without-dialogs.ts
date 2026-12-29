import { app, crashReporter, dialog, shell } from "electron";

/**
 * Electron loads this file before the app, so that no error of the app, not even
 * one while it loads, opens a dialog of Electron or macOS on the screen someone
 * works at. An error nobody caught ends the app with its text on stderr, and an
 * error box puts its text there as if the user read it at once. An address is
 * put there too, in place of being opened in the browser of whoever works here.
 */
process.on("uncaughtException", endWith);
dialog.showErrorBox = (title, content) => console.error(`${title}\n${content}`);
shell.openExternal = async (address) => console.error(`opened ${address}`);
crashReporter.start({ uploadToServer: false, ignoreSystemCrashHandler: true });

function endWith(error: unknown): void {
  console.error(error);
  app.exit(1);
}
