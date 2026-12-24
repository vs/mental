import { type RefObject, useEffect, useEffectEvent } from "react";

/** When `active` ends and took the focused element away, focuses a target. */
export function useRestoreLostFocusAfter(
  active: boolean,
  ...targets: RefObject<HTMLElement | null>[]
): void {
  const restore = useEffectEvent(() => {
    const focusLost = document.activeElement === document.body;
    if (focusLost) targets.find(({ current }) => current)?.current?.focus();
  });
  useEffect(() => {
    if (!active) return;
    return () => restore();
  }, [active]);
}
