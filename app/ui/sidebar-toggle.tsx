import { PanelLeft } from "lucide-react";
import type { Ref } from "react";
import { useCommand } from "./command-button.tsx";
import { shortcutText } from "./shortcuts.ts";

export function SidebarToggle(props: {
  buttonRef: Ref<HTMLButtonElement>;
  shown: boolean;
}) {
  const { title, keys, macKeys, run } = useCommand("sidebar.toggle");
  return (
    <button
      ref={props.buttonRef}
      type="button"
      className="icon-button"
      aria-label="Sidebar"
      aria-expanded={props.shown}
      title={`${title} (${shortcutText({ keys, macKeys })})`}
      onClick={run}
    >
      <PanelLeft size={18} />
    </button>
  );
}
