import { type ComponentProps, createContext, use } from "react";
import type { Command } from "./commands.ts";
import { IconButton } from "./icon-button.tsx";
import { shortcutText } from "./shortcuts.ts";

/** The commands of the window that a button stands in. */
export const WindowCommands = createContext<Command[]>([]);

/** For a place with several, of which some aren't always there. */
export function useCommandOf(): (id: string) => Command {
  const commands = use(WindowCommands);
  return (id) => {
    const command = commands.find((each) => each.id === id);
    if (!command) throw new Error(`This window has no command ${id}.`);
    return command;
  };
}

export const useCommand = (id: string): Command => useCommandOf()(id);

/** Its text is the command's title, unless it holds another. */
export function TextCommandButton(
  props: Omit<ComponentProps<"button">, "id" | "onClick"> & { id: string },
) {
  const { id, ...button } = props;
  const { title, isEnabled, run } = useCommand(id);
  return (
    <button
      type="button"
      aria-disabled={!isEnabled}
      onClick={isEnabled ? run : undefined}
      {...button}
    >
      {props.children ?? title}
    </button>
  );
}

/** Its label is the command's title, unless the place it stands in says more. */
export function CommandButton(
  props: Pick<
    ComponentProps<typeof IconButton>,
    "ref" | "children" | "describedBy"
  > & {
    id: string;
    label?: string;
  },
) {
  const { id, label, ...button } = props;
  const { title, keys, isEnabled, run } = useCommand(id);
  return (
    <IconButton
      label={label ?? title}
      disabled={!isEnabled}
      onClick={run}
      {...(keys !== null && { shortcut: shortcutText(keys) })}
      {...button}
    />
  );
}
