import { app, crashReporter, dialog } from "electron";

/**
 * Electron loads this file before the app, so that no error of the app, not even
 * one while it loads, opens a dialog of Electron or macOS on the screen someone
 * works at. An error nobody caught ends the app with its text on stderr, and an
 * error box puts its text there as if the user read it at once.
 */
process.on("uncaughtException", endWith);
dialog.showErrorBox = (title, content) => console.error(`${title}\n${content}`);
crashReporter.start({ uploadToServer: false, ignoreSystemCrashHandler: true });

function endWith(error: unknown): void {
  console.error(error);
  app.exit(1);
}
