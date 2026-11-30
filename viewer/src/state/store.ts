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
  children(key: Key): readonly Key[];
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
  const children = new Map<Key, Key[]>();
  for (const node of snapshot.nodes) {
    if (node.parent != null) {
      children.set(node.parent, [
        ...(children.get(node.parent) ?? []),
        node.key,
      ]);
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
  const reached = (end: "from" | "to") => {
    const memo = new Map<Key, readonly Edge[]>();
    return (key: Key): readonly Edge[] => {
      const known = memo.get(key);
      if (known !== undefined) return known;
      const edges = snapshot.edges.filter(
        (edge) => edge[end] === key || ancestors(edge[end]).includes(key),
      );
      memo.set(key, edges);
      return edges;
    };
  };

  return {
    root: snapshot.root,
    nodes: snapshot.nodes,
    node: (key) => nodes.get(key),
    children: (key) => children.get(key) ?? [],
    ancestors,
    out: reached("from"),
    into: reached("to"),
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
