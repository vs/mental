import { useEffect } from "react";

const HELD_WITH_OTHERS = ["Alt", "Control", "Meta", "Shift"];

/**
 * Tells the styles whether the page was last used by its keys. The browser's
 * `:focus-visible` also matches a button that a closing dialog gives the focus
 * back to after a click, if a field of the dialog had it.
 */
export function useLastInput(): void {
  useEffect(() => {
    const byKeys = (are: boolean) =>
      document.documentElement.toggleAttribute("data-by-keys", are);
    const press = ({ key }: KeyboardEvent) => {
      if (!HELD_WITH_OTHERS.includes(key)) byKeys(true);
    };
    const point = () => byKeys(false);
    addEventListener("keydown", press, true);
    addEventListener("pointerdown", point, true);
    return () => {
      removeEventListener("keydown", press, true);
      removeEventListener("pointerdown", point, true);
      byKeys(false);
    };
  }, []);
}
