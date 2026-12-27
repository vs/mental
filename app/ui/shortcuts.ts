import type { Command } from "./commands.ts";

type Shortcuts = Pick<Command, "keys" | "macKeys">;

export const isMac = () => navigator.platform.startsWith("Mac");

/** In the order in which macOS writes them. */
const MAC_SIGNS = [
  ["Ctrl", "⌃"],
  ["Shift", "⇧"],
  ["CmdOrCtrl", "⌘"],
] as const;

/** Where the code of a key isn't that of the character it prints. */
const KEY_CODES: Record<string, number> = {
  "-": 189,
  F12: 123,
  Left: 37,
  Right: 39,
};

const ARROWS: Record<string, string> = { Left: "←", Right: "→" };

/** Those of this platform; the first is there on the most keyboard layouts. */
export function shortcutsOf({ keys, macKeys }: Shortcuts): string[] {
  return [isMac() ? macKeys : null, keys].flatMap((each) => each ?? []);
}

/** A command's shortcuts as the user reads them, if it has any. */
export const shortcutText = (shortcuts: Shortcuts): string =>
  shortcutsOf(shortcuts).map(textOf).join(" or ");

/** With Cmd on macOS, and with Ctrl elsewhere. */
function textOf(keys: string): string {
  if (!isMac()) {
    return keys.replace("CmdOrCtrl", "Ctrl");
  }
  const parts = keys.split("+");
  const key = parts.at(-1) as string;
  const held = MAC_SIGNS.filter(([name]) => parts.includes(name));
  return [...held.map(([, sign]) => sign), ARROWS[key] ?? key].join("");
}

/** `event.key` holds another letter where the layout has no Latin ones. */
export function isPressed(keys: string, event: KeyboardEvent): boolean {
  const parts = keys.split("+");
  const key = parts.at(-1) as string;
  const command = parts.includes("CmdOrCtrl");
  return (
    event.keyCode === (KEY_CODES[key] ?? key.charCodeAt(0)) &&
    event.metaKey === (command && isMac()) &&
    event.ctrlKey === (parts.includes("Ctrl") || (command && !isMac())) &&
    event.shiftKey === parts.includes("Shift") &&
    !event.altKey
  );
}
