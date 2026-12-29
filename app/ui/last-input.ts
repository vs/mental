import { useEffect } from "react";

/** Keys that alone do nothing in the page. */
export const MODIFIERS = ["Shift", "Control", "Alt", "Meta", "CapsLock"];

/**
 * Tells the styles whether the page was last used by the pointer. The browser's
 * `:focus-visible` can't: it also matches a button that a closing dialog gives
 * the focus back to after a click, if a field of the dialog had it.
 */
export function useLastInput(): void {
  useEffect(() => {
    const byPointer = (is: boolean) =>
      document.documentElement.toggleAttribute("data-by-pointer", is);
    const press = ({ key }: KeyboardEvent) => {
      if (!MODIFIERS.includes(key)) byPointer(false);
    };
    const point = () => byPointer(true);
    addEventListener("keydown", press, true);
    addEventListener("pointerdown", point, true);
    return () => {
      removeEventListener("keydown", press, true);
      removeEventListener("pointerdown", point, true);
      byPointer(false);
    };
  }, []);
}
