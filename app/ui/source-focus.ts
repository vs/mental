import { type RefObject, useEffect, useLayoutEffect, useState } from "react";
import { restoreLostFocus } from "./lost-focus.ts";

export type SourceFocus = ReturnType<typeof useSourceFocus>;

/** Whether the source has the keyboard focus, which it can get back. */
export function useSourceFocus(source: RefObject<HTMLElement | null>) {
  const [focus, setFocus] = useState<"source" | "awaited" | "elsewhere">(
    "elsewhere",
  );
  useEffect(() => {
    const follow = ({ target }: FocusEvent) =>
      setFocus((target as Element).closest(".source") ? "source" : "elsewhere");
    document.addEventListener("focusin", follow);
    return () => document.removeEventListener("focusin", follow);
  }, []);
  // The text is drawn some time after the state came.
  useLayoutEffect(() => {
    if (focus === "awaited") restoreLostFocus(source);
  });

  return {
    isThere: focus !== "elsewhere",
    /** Once its text is drawn, unless something has the focus by then. */
    restore(): void {
      if (document.activeElement === document.body) setFocus("awaited");
    },
  };
}
