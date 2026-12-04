import type { Key, Store } from "../state/store.js";

type Props = { store: Store; focus: Key; onFocus: (key: Key) => void };

/** Where the focus lies: each node above it, root first, focuses that node. */
export function Breadcrumb({ store, focus, onFocus }: Props) {
  const above = [...store.ancestors(focus)].reverse();
  return (
    <nav aria-label="Breadcrumb" className="breadcrumb">
      <ol>
        {above.map((key) => (
          <li key={key}>
            <button type="button" onClick={() => onFocus(key)}>
              {store.node(key)?.label}
            </button>
          </li>
        ))}
        <li aria-current="location">{store.node(focus)?.label}</li>
      </ol>
    </nav>
  );
}
