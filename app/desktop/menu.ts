import type { MenuItemConstructorOptions } from "electron";
import type { MenuCommand } from "../host/contract.ts";

/**
 * The application menu, with the commands of the window in front. Their keys are
 * only shown here: the page presses them, so none runs its command twice.
 */
export function menuTemplate(menu: {
  commands: MenuCommand[];
  isPackaged: boolean;
  onRun: (id: string) => void;
}): MenuItemConstructorOptions[] {
  return [
    ...(process.platform === "darwin" ? [{ role: "appMenu" } as const] : []),
    { role: "fileMenu" },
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
    { role: "windowMenu" },
  ];
}

const developerItems: MenuItemConstructorOptions[] = [
  { role: "reload" },
  { role: "toggleDevTools" },
  { type: "separator" },
];
