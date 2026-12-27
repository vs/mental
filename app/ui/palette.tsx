import { type RefObject, useState } from "react";
import { type Command, PICKERS } from "./commands.ts";
import { Picker } from "./picker.tsx";
import { shortcutText } from "./shortcuts.ts";
import { counted } from "./wording.ts";

/**
 * All that can be done in the window now, to choose by the words of its title,
 * or by their initials.
 */
export function Palette(props: {
  commands: Command[];
  onClose: () => void;
  focusAfterwards: RefObject<HTMLElement | null>[];
}) {
  const { commands, onClose, focusAfterwards } = props;
  const [query, setQuery] = useState("");
  const found = commandsFound(
    commands.filter(
      ({ id, isEnabled }) => isEnabled && id !== PICKERS.commands,
    ),
    query.toLowerCase(),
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

function commandsFound(commands: Command[], query: string): Command[] {
  const words = query.split(/\s+/);
  const byWords = commands.filter(({ title }) =>
    words.every((word) => title.toLowerCase().includes(word)),
  );
  const byInitials = commands.filter(
    (each) =>
      !byWords.includes(each) && hasInitials(each.title, words.join("")),
  );
  return [...byWords, ...byInitials];
}

/** In their order; words between them may be left out, such as an article. */
function hasInitials(title: string, asked: string): boolean {
  let at = 0;
  for (const word of title.toLowerCase().split(/[\s-]+/)) {
    const initial = /[\p{L}\p{N}]/u.exec(word)?.[0];
    if (initial && asked.startsWith(initial, at)) at += initial.length;
  }
  return at === asked.length;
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
