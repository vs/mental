import type { Key, Store } from "./store.js";

/** How the model is shown: what is in focus, what is open, what is traced. */
export type ViewState = {
  focus: Key;
  open: ReadonlySet<Key>;
  /** Follow what leads to the focus, or what it leads to. */
  trace: "up" | "down" | null;
};

/** The view a project opens on: the system with its build units open. */
export function initialView(store: Store): ViewState {
  return {
    focus: store.root,
    open: new Set([
      store.root,
      ...store.children(store.root).map((node) => node.key),
    ]),
    trace: null,
  };
}

/** Focuses `key` and opens every node it lies under; unknown keys change nothing. */
export function focusOn(view: ViewState, store: Store, key: Key): ViewState {
  if (store.node(key) === undefined) return view;
  return {
    ...view,
    focus: key,
    open: new Set([...view.open, ...store.ancestors(key)]),
  };
}

export function toggle(view: ViewState, key: Key): ViewState {
  const open = new Set(view.open);
  if (!open.delete(key)) open.add(key);
  return { ...view, open };
}

/** The view as a URL hash: the same view always gives the same text. */
export function toUrl(view: ViewState): string {
  const params = new URLSearchParams({ focus: view.focus });
  for (const key of [...view.open].sort()) {
    params.append("open", key);
  }
  if (view.trace !== null) params.set("trace", view.trace);
  return `#${params}`;
}

/**
 * The view a URL hash names, in `store`. Open nodes the store lacks are
 * dropped; a focus it lacks falls back to its nearest ancestor that is
 * there, else the root, and is returned as `gone`. A hash with no focus
 * gives the view a project opens on.
 */
export function fromUrl(
  hash: string,
  store: Store,
): { view: ViewState; gone: Key | null } {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const focus = params.get("focus");
  if (focus === null) return { view: initialView(store), gone: null };
  const open = new Set(
    params.getAll("open").filter((key) => store.node(key) !== undefined),
  );
  const traced = params.get("trace");
  const trace = traced === "up" || traced === "down" ? traced : null;
  if (store.node(focus) !== undefined) {
    return { view: { focus, open, trace }, gone: null };
  }
  const fallback =
    keyAncestors(focus).find((key) => store.node(key) !== undefined) ??
    store.root;
  return {
    view: focusOn({ focus: store.root, open, trace }, store, fallback),
    gone: focus,
  };
}

/**
 * What a key lies under, read from its text alone, nearest first: a derived
 * key without its last `#` part, an ID without its last segment.
 */
function keyAncestors(key: Key): Key[] {
  const chain: Key[] = [];
  for (let at = key; ; ) {
    const cut = Math.max(at.lastIndexOf("#"), at.lastIndexOf("/"));
    if (cut <= 0) return chain;
    at = at.slice(0, cut);
    chain.push(at);
  }
}
