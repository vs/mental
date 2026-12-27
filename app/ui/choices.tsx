import { type RefObject, useLayoutEffect, useRef } from "react";
import type { Found, Place } from "../host/contract.ts";
import { Menu } from "./menu.tsx";
import type { Corner } from "./names.ts";
import { fileName } from "./state/tabs.ts";

/** Several places for one name, to choose from beside the name. */
export function Choices(props: {
  label: string;
  corner: Corner;
  found: Found[];
  folderOf: (place: Place) => string;
  onChoose: (found: Found) => void;
  onClose: () => void;
}) {
  const { label, corner, found, folderOf, onChoose, onClose } = props;
  const anchor = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => open(menu, anchor), []);

  return (
    <>
      <div
        ref={anchor}
        className="choices-anchor"
        style={{
          left: corner.left,
          top: corner.top,
          height: corner.bottom - corner.top,
        }}
      />
      <Menu
        ref={menu}
        aria-label={label}
        className="menu choices"
        onToggle={({ newState }) => newState === "closed" && onClose()}
      >
        {found.map((each) => (
          <button
            key={JSON.stringify(each.place)}
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="menu-item"
            onClick={() => onChoose(each)}
          >
            <span>
              {fileName(each.place.path)}:{each.place.line + 1}
            </span>
            <small>{folderOf(each.place)}</small>
            {each.installedCopy && (
              <small className="warning">Through an installed copy</small>
            )}
            {each.problem && <small className="warning">{each.problem}</small>}
          </button>
        ))}
      </Menu>
    </>
  );
}

function open(
  { current: menu }: RefObject<HTMLElement | null>,
  { current: anchor }: RefObject<HTMLElement | null>,
): void {
  menu?.showPopover({ source: anchor as HTMLElement });
  menu?.querySelector("button")?.focus();
}
