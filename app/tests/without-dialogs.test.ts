import { expect, onTestFinished, test, vi } from "vitest";

/** Runs the file that a test's Electron loads first, with stand-in parts. */
async function withoutDialogs() {
  const electron = {
    app: { exit: vi.fn() },
    crashReporter: { start: vi.fn() },
    dialog: { showErrorBox: vi.fn() },
  };
  vi.doMock("electron", () => electron);
  const before = process.listeners("uncaughtException");
  const printed = vi.spyOn(console, "error").mockReturnValue();
  const added = () =>
    process
      .listeners("uncaughtException")
      .filter((listener) => !before.includes(listener));
  onTestFinished(() => {
    for (const listener of added()) process.off("uncaughtException", listener);
    printed.mockRestore();
    vi.doUnmock("electron");
    vi.resetModules();
  });
  await import("./support/without-dialogs.ts");
  return { electron, printed, listeners: added() };
}

test("an error nobody caught ends the app with its text on stderr", async () => {
  const { electron, printed, listeners } = await withoutDialogs();
  expect(listeners).toHaveLength(1);
  const error = new Error("a mistake");
  listeners[0]?.(error, "uncaughtException");
  expect(printed).toHaveBeenCalledExactlyOnceWith(error);
  expect(electron.app.exit).toHaveBeenCalledExactlyOnceWith(1);
});

test("an error box ends the app with its text on stderr", async () => {
  const { electron, printed } = await withoutDialogs();
  electron.dialog.showErrorBox("Mental can't start", "The disk is full.");
  expect(printed).toHaveBeenCalledExactlyOnceWith(
    "Mental can't start\nThe disk is full.",
  );
  expect(electron.app.exit).toHaveBeenCalledExactlyOnceWith(1);
});

test("a crash is kept from macOS and sent nowhere", async () => {
  const { electron } = await withoutDialogs();
  expect(electron.crashReporter.start).toHaveBeenCalledExactlyOnceWith({
    uploadToServer: false,
    ignoreSystemCrashHandler: true,
  });
});
