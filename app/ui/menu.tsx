import {
  type ComponentProps,
  type KeyboardEvent,
  type RefObject,
  useLayoutEffect,
} from "react";
import { isShortcut } from "./rows-in-sight.ts";

/** A list over the page that takes the focus, and gives it back once closed. */
export function Menu(
  props: Omit<ComponentProps<"div">, "ref"> & {
    ref: RefObject<HTMLDivElement | null>;
  },
) {
  const { ref } = props;
  // What hides the page around an open menu would show it again with the page.
  useLayoutEffect(() => {
    const menu = ref.current;
    return () => menu?.hidePopover();
  }, [ref]);
  return <div popover="auto" role="menu" onKeyDown={moveFocus} {...props} />;
}

function moveFocus(event: KeyboardEvent<HTMLElement>): void {
  const menu = event.currentTarget;
  // The focus is back where it was when the browser moves it on from there.
  if (event.key === "Tab") menu.hidePopover();
  const items = [...menu.querySelectorAll("button")];
  const at = items.findIndex((item) => item.matches(":focus"));
  const next = {
    ArrowDown: (at + 1) % items.length,
    ArrowUp: at - 1,
    Home: 0,
    End: -1,
  }[event.key];
  const target =
    next === undefined ? startingWith(items, at, event) : items.at(next);
  if (!target) return;
  event.preventDefault();
  target.focus();
}

/** The next item after the one at `at` that starts with the typed letter. */
function startingWith(items: HTMLElement[], at: number, event: KeyboardEvent) {
  if (isShortcut(event) || event.key.length > 1) return undefined;
  const letter = event.key.toLowerCase();
  return [...items.slice(at + 1), ...items.slice(0, at)].find((item) =>
    item.textContent.trim().toLowerCase().startsWith(letter),
  );
}
