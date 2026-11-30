import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import type { Node } from "../contract/snapshot.js";
import type { Key, Store } from "../state/store.js";
import type { ViewState } from "../state/view.js";

type Props = {
  store: Store;
  view: ViewState;
  onFocus: (key: Key) => void;
  onToggle: (key: Key) => void;
};

/** One shown row: a node and how deep it lies. */
type Row = { node: Node; key: Key; level: number };

/** The rows shown: the root's children, and the children of each open row. */
function rows(store: Store, view: ViewState): Row[] {
  const shown: Row[] = [];
  const walk = (key: Key, level: number) => {
    for (const child of store.children(key)) {
      shown.push({ node: child, key: child.key, level });
      if (view.open.has(child.key)) walk(child.key, level + 1);
    }
  };
  walk(store.root, 1);
  return shown;
}

/**
 * The model as a tree, reachable by keyboard alone: arrows move, Right opens
 * or steps in, Left closes or steps out, Enter focuses.
 */
export function Tree({ store, view, onFocus, onToggle }: Props) {
  const shown = rows(store, view);
  const [active, setActive] = useState<Key>(view.focus);
  const items = useRef(new Map<Key, HTMLDivElement>());
  const current = shown.some((row) => row.key === active)
    ? active
    : shown[0]?.key;

  useEffect(() => {
    setActive(view.focus);
  }, [view.focus]);

  const move = (key: Key | undefined) => {
    if (key === undefined) return;
    setActive(key);
    items.current.get(key)?.focus();
  };

  const onKeyDown = (event: KeyboardEvent, row: Row, at: number) => {
    const hasChildren = store.children(row.key).length > 0;
    const open = view.open.has(row.key);
    switch (event.key) {
      case "ArrowDown":
        move(shown[at + 1]?.key);
        break;
      case "ArrowUp":
        move(shown[at - 1]?.key);
        break;
      case "ArrowRight":
        if (open) move(shown[at + 1]?.key);
        else if (hasChildren) onToggle(row.key);
        break;
      case "ArrowLeft":
        if (open) onToggle(row.key);
        else move(store.ancestors(row.key)[0]);
        break;
      case "Enter":
      case " ":
        onFocus(row.key);
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  return (
    <div role="tree" aria-label="Model" className="tree">
      {shown.map((row, at) => {
        const { node } = row;
        const hasChildren = store.children(row.key).length > 0;
        const open = view.open.has(row.key);
        const problems = store.problems(row.key);
        return (
          <div
            key={row.key}
            ref={(element) => {
              if (element === null) items.current.delete(row.key);
              else items.current.set(row.key, element);
            }}
            role="treeitem"
            aria-level={row.level}
            aria-selected={row.key === view.focus}
            aria-expanded={hasChildren ? open : undefined}
            tabIndex={row.key === current ? 0 : -1}
            className={node.derived ? "tree-row derived" : "tree-row"}
            style={{ paddingLeft: `${row.level * 12}px` }}
            onClick={() => onFocus(row.key)}
            onKeyDown={(event) => onKeyDown(event, row, at)}
          >
            <span className="tree-toggle" aria-hidden="true">
              {hasChildren ? (open ? "▾" : "▸") : ""}
            </span>
            <span className="tree-label">{node.label}</span>
            {problems > 0 && (
              <span className="badge-problem" title={`${problems} problems`}>
                {problems}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
