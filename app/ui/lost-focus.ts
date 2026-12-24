import { type RefObject, useEffect, useEffectEvent } from "react";

/** Focuses the first target there is, if the focused element was taken away. */
export function restoreLostFocus(
  ...targets: RefObject<HTMLElement | null>[]
): void {
  const focusLost = document.activeElement === document.body;
  if (focusLost) targets.find(({ current }) => current)?.current?.focus();
}

/** When `active` ends and took the focused element away, focuses a target. */
export function useRestoreLostFocusAfter(
  active: boolean,
  ...targets: RefObject<HTMLElement | null>[]
): void {
  const restore = useEffectEvent(() => restoreLostFocus(...targets));
  useEffect(() => {
    if (!active) return;
    return () => restore();
  }, [active]);
}
