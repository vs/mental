import { Check, ChevronsUpDown, Settings } from "lucide-react";
import { type MouseEvent, type ToggleEvent, useId, useRef } from "react";
import type { Workspace } from "../host/contract.ts";
import { useCommandOf } from "./command-button.tsx";
import type { Command } from "./commands.ts";
import { Menu } from "./menu.tsx";
import { folderCount } from "./workspaces.tsx";

interface SwitcherProps {
  workspaces: Workspace[];
  shown: Workspace;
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
  const { id, workspaces, shown } = props;
  const commandOf = useCommandOf();
  const manage = commandOf("workspace.manage");
  const menu = useRef<HTMLDivElement>(null);
  const hides = {
    type: "button",
    className: "menu-item",
    tabIndex: -1,
    popoverTarget: id,
    popoverTargetAction: "hide",
  } as const;
  const choosing = ({ isEnabled, run }: Command) => ({
    "aria-disabled": !isEnabled,
    onClick(event: MouseEvent) {
      if (isEnabled) run();
      else event.preventDefault();
    },
  });

  return (
    <Menu
      ref={menu}
      id={id}
      aria-label="Workspaces"
      className="menu"
      onToggle={focusChecked}
    >
      {workspaces.map((each) => (
        <button
          key={each.id}
          {...hides}
          role="menuitemradio"
          aria-checked={each === shown}
          {...(each !== shown &&
            choosing(commandOf(`workspace.switch:${each.id}`)))}
        >
          <Check size={15} />
          <span>{each.name}</span>
          <small>{folderCount(each.repositories)}</small>
        </button>
      ))}
      <hr />
      <button {...hides} role="menuitem" {...choosing(manage)}>
        <Settings size={15} />
        <span>{manage.title}</span>
      </button>
    </Menu>
  );
}

function focusChecked(event: ToggleEvent<HTMLElement>): void {
  if (event.newState !== "open") return;
  const checked = '[aria-checked="true"]';
  event.currentTarget.querySelector<HTMLElement>(checked)?.focus();
}
