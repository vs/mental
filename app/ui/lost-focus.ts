import { type RefObject, useEffect, useEffectEvent } from "react";

let isGiving = false;
/** Whether the focus that comes in now comes from here, not from the user. */
export const isFocusGiven = () => isGiving;

/** What had the focus last, unless the user took it from there to nothing. */
let last: Element | undefined;
document.addEventListener("focusin", ({ target }) => {
  last = target as Element;
});
document.addEventListener("focusout", () => {
  // Until then, what is being removed is still there. What has the focus as the
  // window itself loses it keeps it.
  queueMicrotask(() => {
    const isNowhere = document.activeElement === document.body;
    if (isNowhere && last?.isConnected && !closesWithoutFocus(last)) {
      last = undefined;
    }
  });
});

/** An open menu or dialog has the focus until it closes. */
const closesWithoutFocus = (element: Element) =>
  element.closest("[popover], dialog") !== null;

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

/** When `active` ends and what had the focus is gone, focuses a target. */
export function useRestoreLostFocusAfter(
  active: boolean,
  ...targets: RefObject<HTMLElement | null>[]
): void {
  const restore = useEffectEvent(() => {
    if (last?.isConnected === false) restoreLostFocus(...targets);
  });
  useEffect(() => {
    if (!active) return;
    return () => restore();
  }, [active]);
}
