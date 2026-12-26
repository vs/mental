import { type RefObject, useState } from "react";
import { type Command, PICKERS } from "./commands.ts";
import { Picker } from "./picker.tsx";
import { shortcutText } from "./shortcuts.ts";
import { counted } from "./wording.ts";

/** All that can be done in the window now, to choose by the words of its title. */
export function Palette(props: {
  commands: Command[];
  onClose: () => void;
  focusAfterwards: RefObject<HTMLElement | null>[];
}) {
  const { commands, onClose, focusAfterwards } = props;
  const [query, setQuery] = useState("");
  const words = query.toLowerCase().split(/\s+/);
  const found = commands.filter(
    ({ id, title, isEnabled }) =>
      isEnabled &&
      id !== PICKERS.commands &&
      words.every((word) => title.toLowerCase().includes(word)),
  );
  return (
    <Picker
      label="All commands"
      placeholder="Search commands by name"
      query={query}
      onQuery={setQuery}
      found={{
        query,
        items: found.map(itemOf),
        isGone: ({ id }) => !found.some((each) => each.id === id),
      }}
      isBusy={false}
      status={
        found.length === 0
          ? "No command found."
          : `${counted(found.length, "command", "commands")}.`
      }
      onChoose={({ run }) => {
        onClose();
        run();
      }}
      onClose={onClose}
      focusAfterwards={focusAfterwards}
    >
      {null}
    </Picker>
  );
}

function itemOf(command: Command) {
  const { id, title, keys } = command;
  const shortcut = keys !== null && shortcutText(keys);
  return {
    key: id,
    value: command,
    spoken: shortcut ? `${title}, ${shortcut}` : title,
    shown: (
      <>
        <span>{title}</span>
        {shortcut && <kbd>{shortcut}</kbd>}
      </>
    ),
  };
}
