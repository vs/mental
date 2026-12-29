import { X } from "lucide-react";
import { type ReactNode, type RefObject, useId } from "react";
import { IconButton } from "./icon-button.tsx";
import { useRestoreLostFocusAfter } from "./lost-focus.ts";

export interface SidePanelProps {
  onClose: () => void;
  /** What takes the focus when the panel closes with it. */
  focusAfterwards: RefObject<HTMLElement | null>[];
}

/** The place at the right for what isn't a tab's: closed until it is needed. */
export function SidePanel(
  props: SidePanelProps & { title: string; children: ReactNode },
) {
  const { title, onClose, focusAfterwards, children } = props;
  const id = useId();
  useRestoreLostFocusAfter(true, ...focusAfterwards);
  return (
    <aside
      className="side-panel"
      aria-labelledby={id}
      onKeyDown={(event) => event.key === "Escape" && onClose()}
    >
      <header>
        <h2 id={id}>{title}</h2>
        <IconButton label="Close" onClick={onClose}>
          <X size={16} />
        </IconButton>
      </header>
      {children}
    </aside>
  );
}
