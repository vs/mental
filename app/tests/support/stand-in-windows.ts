import type { Windows } from "../../desktop/handlers.ts";

/** No window of the app, but for what a test gives it. */
export function standInWindows(given: Partial<Windows> = {}): Windows {
  return {
    pickFolder: async () => null,
    pickProgram: async () => null,
    openInBrowser: async () => {},
    onMainClosed: () => {},
    send: () => {},
    show: async () => {},
    isOpen: () => false,
    close: () => {},
    setCommands: () => {},
    problems: () => [],
    ...given,
  };
}
