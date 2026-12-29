import {
  type ComponentProps,
  type KeyboardEvent,
  type RefObject,
  useLayoutEffect,
  useRef,
} from "react";
import type { Corner } from "./names.ts";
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

/** A menu that is open beside a place on the page for as long as it is there. */
export function MenuAt(
  props: ComponentProps<typeof Menu> & {
    corner: Corner;
    onClose: () => void;
  },
) {
  const { ref, corner, onClose, className = "", ...menuProps } = props;
  const anchor = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => open(ref, anchor), [ref]);

  return (
    <>
      <div
        ref={anchor}
        className="menu-anchor"
        style={{
          left: corner.left,
          top: corner.top,
          height: corner.bottom - corner.top,
        }}
      />
      <Menu
        ref={ref}
        className={`menu beside ${className}`}
        onToggle={({ newState }) => newState === "closed" && onClose()}
        // The focus stays where the closed menu gives it back.
        onKeyDownCapture={(event) =>
          event.key === "Tab" && event.preventDefault()
        }
        {...menuProps}
      />
    </>
  );
}

export const isMenuOpen = () =>
  document.querySelector("[role=menu]:popover-open") !== null;

/** Tells of each menu just before it opens, until the signal ends it. */
export function whenMenuOpens(act: () => void, signal: AbortSignal): void {
  document.addEventListener(
    "beforetoggle",
    ({ target, newState }) => {
      const isMenu = (target as Element).matches("[role=menu]");
      if (newState === "open" && isMenu) act();
    },
    { signal, capture: true },
  );
}

function open(
  { current: menu }: RefObject<HTMLElement | null>,
  { current: anchor }: RefObject<HTMLElement | null>,
): void {
  menu?.showPopover({ source: anchor as HTMLElement });
  menu?.querySelector("button")?.focus();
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
