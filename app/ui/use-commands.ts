import { useEffect, useEffectEvent } from "react";
import type { Host, PageName } from "../host/contract.ts";
import { brokenOff } from "./answers.ts";
import { type Command, PICKERS } from "./commands.ts";
import { isPressed, shortcutsOf } from "./shortcuts.ts";

const PICKER_COMMANDS: string[] = Object.values(PICKERS);

/** Runs a window's commands by their keys and from the application menu. */
export function useCommands(
  host: Host,
  page: PageName,
  commands: Command[],
): void {
  const run = useEffectEvent((id: string) => {
    const command = commands.find((each) => each.id === id);
    if (command?.isEnabled && isReachable(id)) command.run();
  });
  const press = useEffectEvent((event: KeyboardEvent) => {
    const pressed = commands.find((command) =>
      shortcutsOf(command).some((keys) => isPressed(keys, event)),
    );
    if (!pressed) return;
    event.preventDefault();
    if (!event.repeat) run(pressed.id);
  });

  useEffect(() => {
    const listener = (event: KeyboardEvent) => press(event);
    addEventListener("keydown", listener);
    return () => removeEventListener("keydown", listener);
  }, []);

  useEffect(
    () =>
      host.on("command.run", (asked) => {
        if (asked.page === page) run(asked.id);
      }),
    [host, page],
  );

  const offered = JSON.stringify(
    commands.map((command) => ({
      id: command.id,
      title: command.title,
      keys: shortcutsOf(command)[0] ?? null,
      isEnabled: command.isEnabled,
    })),
  );
  useEffect(() => {
    host
      .request("menu.show", { page, commands: JSON.parse(offered) })
      .catch(brokenOff);
  }, [host, page, offered]);
}

/** An open dialog is answered first, but one picker gives way to another. */
function isReachable(id: string): boolean {
  const dialog = document.querySelector("dialog:modal");
  return !dialog || (dialog.matches(".picker") && PICKER_COMMANDS.includes(id));
}
