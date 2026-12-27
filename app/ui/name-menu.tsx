import { useEffect, useRef } from "react";
import { useCommandOf } from "./command-button.tsx";
import { MenuAt } from "./menu.tsx";
import type { PressedName } from "./names.ts";
import { shortcutText } from "./shortcuts.ts";

const ACTIONS = ["source.declaration", "source.usages", "source.signature"];

/** What a name in the source can be asked for. The cursor is on that name. */
export function NameMenu(props: { pressed: PressedName; onClose: () => void }) {
  const { pressed, onClose } = props;
  const commandOf = useCommandOf();
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => endWithPage(menu.current as HTMLElement), []);

  return (
    <MenuAt
      ref={menu}
      aria-label={`Actions for ${pressed.name.text}`}
      corner={pressed.corner}
      onClose={onClose}
    >
      {ACTIONS.map(commandOf).map((command) => {
        const shortcut = shortcutText(command);
        return (
          <button
            key={command.id}
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="menu-item"
            aria-label={`${command.title}, ${shortcut}`}
            onClick={() => {
              onClose();
              command.run();
            }}
          >
            <span>{command.title}</span>
            <kbd>{shortcut}</kbd>
          </button>
        );
      })}
    </MenuAt>
  );
}

const ENDINGS = ["scroll", "resize", "blur", "focusin"];

/** For what the browser leaves a popover open: it ends only by click and key. */
function endWithPage(menu: HTMLElement): () => void {
  const listening = new AbortController();
  const { signal } = listening;
  const end = ({ target }: Event) => {
    if (!(target instanceof Node && menu.contains(target))) menu.hidePopover();
  };
  for (const type of ENDINGS) {
    addEventListener(type, end, { signal, capture: true });
  }
  return () => listening.abort();
}
