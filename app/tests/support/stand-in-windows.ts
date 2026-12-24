import type { Windows } from "../../desktop/handlers.ts";

/** No window of the app, but for what a test gives it. */
export function standInWindows(given: Partial<Windows> = {}): Windows {
  return {
    pickFolder: async () => null,
    send: () => {},
    show: async () => {},
    isOpen: () => false,
    close: () => {},
    ...given,
  };
}
