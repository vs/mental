import type { Edge, Node, Snapshot } from "../contract/snapshot.js";

/** A node's key: a record's ID, or a derived node's key. */
export type Key = string;

/** A snapshot, indexed for the questions a viewer asks of it. */
export interface Store {
  readonly root: Key;
  /** Every node, by key. */
  readonly nodes: readonly Node[];
  node(key: Key): Node | undefined;
  /** In the snapshot's order: by key. */
  children(key: Key): readonly Node[];
  /** Nearest first, the root last; none for the root. */
  ancestors(key: Key): readonly Key[];
  /** The edges from `key` or anything under it. */
  out(key: Key): readonly Edge[];
  /** The edges into `key` or anything under it. */
  into(key: Key): readonly Edge[];
  source(path: string): string | undefined;
  /**
   * In `key` and everything under it: unresolved sites, anchors that are not
   * exact, and diagnostics.
   */
  problems(key: Key): number;
}

export function index(snapshot: Snapshot): Store {
  const nodes = new Map(snapshot.nodes.map((node) => [node.key, node]));
  const children = new Map<Key, Node[]>();
  for (const node of snapshot.nodes) {
    if (node.parent != null) {
      children.set(node.parent, [...(children.get(node.parent) ?? []), node]);
    }
  }
  const sources = new Map(
    snapshot.sources.map((source) => [source.path, source.text]),
  );
  const ancestors = (key: Key): Key[] => {
    const chain: Key[] = [];
    for (
      let at = nodes.get(key)?.parent;
      at != null;
      at = nodes.get(at)?.parent
    ) {
      chain.push(at);
    }
    return chain;
  };
  const problems = new Map<Key, number>();
  for (const node of snapshot.nodes) {
    const count = own(node);
    for (const at of [node.key, ...ancestors(node.key)]) {
      problems.set(at, (problems.get(at) ?? 0) + count);
    }
  }
  // Each edge is filed under both its ends and all their ancestors, once.
  const out = new Map<Key, Edge[]>();
  const into = new Map<Key, Edge[]>();
  const file = (under: Map<Key, Edge[]>, end: Key, edge: Edge) => {
    for (const at of [end, ...ancestors(end)]) {
      const edges = under.get(at);
      if (edges === undefined) under.set(at, [edge]);
      else edges.push(edge);
    }
  };
  for (const edge of snapshot.edges) {
    file(out, edge.from, edge);
    file(into, edge.to, edge);
  }

  return {
    root: snapshot.root,
    nodes: snapshot.nodes,
    node: (key) => nodes.get(key),
    children: (key) => children.get(key) ?? [],
    ancestors,
    out: (key) => out.get(key) ?? [],
    into: (key) => into.get(key) ?? [],
    source: (path) => sources.get(path),
    problems: (key) => problems.get(key) ?? 0,
  };
}

/** The problems of one node, not counting those under it. */
function own(node: Node): number {
  const unresolved = node.unresolved == null ? 0 : 1;
  const anchor =
    node.anchor == null || node.anchor.status.state === "exact" ? 0 : 1;
  return unresolved + anchor + node.diagnostics.length;
}
