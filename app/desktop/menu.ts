import type { MenuItemConstructorOptions } from "electron";
import type { MenuCommand, PageName } from "../host/contract.ts";

/**
 * The application menu, with the commands of the window in front. Their keys are
 * only shown here: the page presses them, so none runs its command twice.
 */
export function menuTemplate(menu: {
  page: PageName;
  commands: MenuCommand[];
  isPackaged: boolean;
  onRun: (id: string) => void;
}): MenuItemConstructorOptions[] {
  const isMac = process.platform === "darwin";
  return [
    ...(isMac ? [{ role: "appMenu" } as const] : []),
    {
      role: "fileMenu",
      submenu: [
        ...CLOSING_KEYS[menu.page].map((accelerator, at) => ({
          role: "close" as const,
          accelerator,
          visible: at === 0,
        })),
        ...(isMac ? [] : [{ role: "quit" } as const]),
      ],
    },
    { role: "editMenu" },
    {
      label: "Commands",
      submenu: menu.commands.map(({ id, title, keys, isEnabled }) => ({
        // One "&" alone would mark the letter after it.
        label: title.replaceAll("&", "&&"),
        enabled: isEnabled,
        click: () => menu.onRun(id),
        ...(keys !== null && { accelerator: keys, registerAccelerator: false }),
      })),
    },
    {
      label: "View",
      submenu: [
        // Either would leave the user of the packaged app without the open tabs.
        ...(menu.isPackaged ? [] : developerItems),
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      role: "windowMenu",
      // Electron's own closes the window with Ctrl-W there.
      ...(!isMac && { submenu: [{ role: "minimize" }, { role: "zoom" }] }),
    },
  ];
}

/** The menu shows the first. In the main window, Cmd-W closes a tab. */
const CLOSING_KEYS = {
  main: ["CmdOrCtrl+Shift+W"],
  manage: ["CmdOrCtrl+W", "CmdOrCtrl+Shift+W"],
};

const developerItems: MenuItemConstructorOptions[] = [
  { role: "reload" },
  { role: "toggleDevTools" },
  { type: "separator" },
];
