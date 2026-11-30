import type { Snapshot } from "../contract/snapshot.js";
import { index, type Key, type Store } from "./store.js";
import { focusOn, initialView, type ViewState } from "./view.js";

/** A model shown in the viewer. */
export type Loaded = { store: Store; view: ViewState };

/**
 * The view moved from `previous` to `next`: the focus stays when `next` has
 * it, else moves to its nearest ancestor in `previous` that `next` has, else
 * to the root, and is returned as `gone`. Open nodes `next` lacks are dropped.
 */
export function reconcile(
  view: ViewState,
  previous: Store,
  next: Store,
): { view: ViewState; gone: Key | null } {
  const kept = (key: Key) => next.node(key) !== undefined;
  const open = new Set([...view.open].filter(kept));
  const at = { ...view, focus: next.root, open };
  if (kept(view.focus)) {
    return { view: focusOn(at, next, view.focus), gone: null };
  }
  const fallback = previous.ancestors(view.focus).find(kept) ?? next.root;
  return { view: focusOn(at, next, fallback), gone: view.focus };
}

/**
 * What the viewer shows after the core answered: the new model, with the
 * view kept where it can be; or, when the core gave an error, the model
 * shown before, if any, and the error.
 */
export function reload(
  current: Loaded | null,
  outcome: { snapshot: Snapshot } | { error: string },
): { loaded: Loaded | null; gone: Key | null; error: string | null } {
  if ("error" in outcome) {
    return { loaded: current, gone: null, error: outcome.error };
  }
  const store = index(outcome.snapshot);
  if (current === null) {
    return {
      loaded: { store, view: initialView(store) },
      gone: null,
      error: null,
    };
  }
  const { view, gone } = reconcile(current.view, current.store, store);
  return { loaded: { store, view }, gone, error: null };
}
