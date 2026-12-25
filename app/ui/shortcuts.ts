import { useEffect, useEffectEvent } from "react";

const isMac = () => navigator.platform.startsWith("Mac");

/** How a shortcut is written: Cmd on macOS, and Ctrl elsewhere. */
export const shortcutText = (letter: string) =>
  isMac() ? `⌘${letter}` : `Ctrl+${letter}`;

/** Runs this for Cmd and the capital letter on macOS, and Ctrl elsewhere. */
export function useShortcut(letter: string, run: () => void): void {
  const press = useEffectEvent((event: KeyboardEvent) => {
    if (!isPressed(letter, event)) return;
    event.preventDefault();
    if (!event.repeat) run();
  });
  useEffect(() => {
    const listen = (event: KeyboardEvent) => press(event);
    addEventListener("keydown", listen);
    return () => removeEventListener("keydown", listen);
  }, []);
}

function isPressed(letter: string, event: KeyboardEvent): boolean {
  const { keyCode, metaKey, ctrlKey, altKey, shiftKey } = event;
  const [held, other] = isMac() ? [metaKey, ctrlKey] : [ctrlKey, metaKey];
  // `key` holds another letter where the keyboard layout has no Latin ones.
  const isLetter = keyCode === letter.charCodeAt(0);
  return isLetter && held && !other && !altKey && !shiftKey;
}
