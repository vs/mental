import { Check, ChevronsUpDown, Settings } from "lucide-react";
import {
  type KeyboardEvent,
  type MouseEvent,
  type ToggleEvent,
  useId,
  useLayoutEffect,
  useRef,
} from "react";
import type { Workspace } from "../host/contract.ts";
import { folderCount } from "./workspaces.tsx";

interface SwitcherProps {
  workspaces: Workspace[];
  shown: Workspace;
  /** Nothing chosen would be sent now. */
  busy: boolean;
  onOpen: (workspace: string) => void;
  onManage: () => void;
}

/** Names the open workspace, and opens another one or Manage Workspaces. */
export function Switcher(props: SwitcherProps) {
  const id = useId();
  return (
    <>
      <button
        type="button"
        className="switcher"
        aria-label={`Workspace: ${props.shown.name}`}
        aria-haspopup="menu"
        popoverTarget={id}
      >
        <ChevronsUpDown size={15} />
        <span>{props.shown.name}</span>
      </button>
      <SwitcherMenu id={id} {...props} />
    </>
  );
}

function SwitcherMenu(props: SwitcherProps & { id: string }) {
  const { id, workspaces, shown, busy, onOpen, onManage } = props;
  const menu = useRef<HTMLDivElement>(null);
  const hides = {
    type: "button",
    className: "menu-item",
    tabIndex: -1,
    popoverTarget: id,
    popoverTargetAction: "hide",
    "aria-disabled": busy,
  } as const;
  const choice = (choose: () => void) => (event: MouseEvent) => {
    if (busy) event.preventDefault();
    else choose();
  };

  // A hidden sidebar hides an open menu, which would come back with it.
  useLayoutEffect(() => {
    const shownMenu = menu.current;
    return () => shownMenu?.hidePopover();
  }, []);

  return (
    <div
      ref={menu}
      id={id}
      popover="auto"
      role="menu"
      aria-label="Workspaces"
      className="menu"
      onToggle={focusChecked}
      onKeyDown={moveFocus}
    >
      {workspaces.map((each) => (
        <button
          key={each.id}
          {...hides}
          role="menuitemradio"
          aria-checked={each === shown}
          onClick={choice(() => each !== shown && onOpen(each.id))}
        >
          <Check size={15} />
          <span>{each.name}</span>
          <small>{folderCount(each.repositories)}</small>
        </button>
      ))}
      <hr />
      <button {...hides} role="menuitem" onClick={choice(onManage)}>
        <Settings size={15} />
        <span>Manage workspaces…</span>
      </button>
    </div>
  );
}

function focusChecked(event: ToggleEvent<HTMLElement>): void {
  if (event.newState !== "open") return;
  const checked = '[aria-checked="true"]';
  event.currentTarget.querySelector<HTMLElement>(checked)?.focus();
}

function moveFocus(event: KeyboardEvent<HTMLElement>): void {
  const menu = event.currentTarget;
  // The focus is back on the switcher when the browser moves it on from there.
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
