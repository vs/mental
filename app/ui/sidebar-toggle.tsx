import { PanelLeft } from "lucide-react";
import { type Ref, useEffect, useEffectEvent } from "react";

const isMac = () => navigator.platform.startsWith("Mac");

/** Shows or hides the sidebar, also by Cmd-B on macOS and Ctrl-B elsewhere. */
export function SidebarToggle(props: {
  buttonRef: Ref<HTMLButtonElement>;
  shown: boolean;
  onToggle: () => void;
}) {
  const press = useEffectEvent((event: KeyboardEvent) => {
    if (!isShortcut(event)) return;
    event.preventDefault();
    if (!event.repeat) props.onToggle();
  });
  useEffect(() => {
    const listen = (event: KeyboardEvent) => press(event);
    addEventListener("keydown", listen);
    return () => removeEventListener("keydown", listen);
  }, []);

  return (
    <button
      ref={props.buttonRef}
      type="button"
      className="icon-button"
      aria-label="Sidebar"
      aria-expanded={props.shown}
      title={`Show or hide the sidebar (${isMac() ? "⌘B" : "Ctrl+B"})`}
      onClick={props.onToggle}
    >
      <PanelLeft size={18} />
    </button>
  );
}

// `key` holds another letter where the keyboard layout has no Latin ones.
const B = 66;

function isShortcut(event: KeyboardEvent): boolean {
  const { keyCode, metaKey, ctrlKey, altKey, shiftKey } = event;
  const [held, other] = isMac() ? [metaKey, ctrlKey] : [ctrlKey, metaKey];
  return keyCode === B && held && !other && !altKey && !shiftKey;
}
