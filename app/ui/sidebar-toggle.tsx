import { PanelLeft } from "lucide-react";
import type { Ref } from "react";
import { shortcutText, useShortcut } from "./shortcuts.ts";

export function SidebarToggle(props: {
  buttonRef: Ref<HTMLButtonElement>;
  shown: boolean;
  onToggle: () => void;
}) {
  useShortcut("B", props.onToggle);

  return (
    <button
      ref={props.buttonRef}
      type="button"
      className="icon-button"
      aria-label="Sidebar"
      aria-expanded={props.shown}
      title={`Show or hide the sidebar (${shortcutText("B")})`}
      onClick={props.onToggle}
    >
      <PanelLeft size={18} />
    </button>
  );
}
