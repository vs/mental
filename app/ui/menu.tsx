import {
  type ComponentProps,
  type KeyboardEvent,
  type RefObject,
  useLayoutEffect,
} from "react";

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
  if (next === undefined) return;
  event.preventDefault();
  items.at(next)?.focus();
}
