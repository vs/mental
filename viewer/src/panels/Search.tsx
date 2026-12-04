import { type KeyboardEvent, useId, useState } from "react";
import { search } from "../state/search.js";
import type { Key, Store } from "../state/store.js";

/** How many results the list shows. */
const LIMIT = 10;

type Props = { store: Store; onPick: (key: Key) => void };

/** Finds a node by its key or label: type, move with the arrows, Enter picks. */
export function Search({ store, onPick }: Props) {
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState(0);
  const list = useId();
  const found = search(store, query, LIMIT);

  const pick = (key: Key) => {
    onPick(key);
    setQuery("");
    setChosen(0);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const last = found.length - 1;
    switch (event.key) {
      case "ArrowDown":
        setChosen(Math.min(last, chosen + 1));
        break;
      case "ArrowUp":
        setChosen(Math.max(0, chosen - 1));
        break;
      case "Enter": {
        const node = found[chosen];
        if (node !== undefined) pick(node.key);
        break;
      }
      case "Escape":
        setQuery("");
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  return (
    <div className="search">
      <input
        type="search"
        name="search"
        aria-label="Search the model"
        placeholder="Search the model"
        role="combobox"
        aria-expanded={found.length > 0}
        aria-controls={list}
        aria-activedescendant={
          found.length > 0 ? `${list}-${chosen}` : undefined
        }
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setChosen(0);
        }}
        onKeyDown={onKeyDown}
      />
      {found.length > 0 && (
        <div
          role="listbox"
          id={list}
          aria-label="Results"
          className="search-results"
        >
          {found.map(({ key, label }, at) => (
            <div
              key={key}
              id={`${list}-${at}`}
              role="option"
              aria-selected={at === chosen}
              tabIndex={-1}
              className="search-result"
              onMouseDown={(event) => {
                // Picks on press, so the input keeps its focus; the keyboard
                // reaches the options through the combobox.
                event.preventDefault();
                pick(key);
              }}
            >
              <span className="search-label">{label}</span>
              <span className="search-key">{key}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
