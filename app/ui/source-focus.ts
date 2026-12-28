import { type RefObject, useEffect, useLayoutEffect, useState } from "react";
import { restoreLostFocus } from "./lost-focus.ts";

export type SourceFocus = ReturnType<typeof useSourceFocus>;

/** Whether the source has the keyboard focus, which it can get back. */
export function useSourceFocus(
  source: RefObject<HTMLElement | null>,
  workspace: string | undefined,
) {
  const [isFocused, setIsFocused] = useState(false);
  const [awaitedIn, setAwaitedIn] = useState<string>();
  const isAwaited = awaitedIn !== undefined && awaitedIn === workspace;
  useEffect(() => {
    // An element keeps the focus while the window itself is without it.
    const follow = () => {
      const focused = document.activeElement as Element;
      setIsFocused(focused.closest(".source") !== null);
      setAwaitedIn(undefined);
    };
    document.addEventListener("focusin", follow);
    document.addEventListener("focusout", follow);
    return () => {
      document.removeEventListener("focusin", follow);
      document.removeEventListener("focusout", follow);
    };
  }, []);
  // The text is drawn some time after the state came.
  useLayoutEffect(() => {
    if (isAwaited) restoreLostFocus(source);
  });

  return {
    isThere: isFocused || isAwaited,
    /** Once its text is drawn, unless something has the focus by then. */
    restore(id: string): void {
      if (document.activeElement === document.body) setAwaitedIn(id);
    },
  };
}
