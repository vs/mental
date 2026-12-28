import { type RefObject, useEffect, useEffectEvent } from "react";

let isGiving = false;
/** Whether the focus that comes in now comes from here, not from the user. */
export const isFocusGiven = () => isGiving;

/**
 * Focuses the first target there is, if nothing has the focus. Doesn't scroll
 * to it: the focus may have been nowhere before too.
 */
export function restoreLostFocus(
  ...targets: RefObject<HTMLElement | null>[]
): void {
  if (document.activeElement !== document.body) return;
  const target = targets.find(({ current }) => current);
  isGiving = true;
  target?.current?.focus({ preventScroll: true });
  isGiving = false;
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
