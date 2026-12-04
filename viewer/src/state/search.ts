import type { Node } from "../contract/snapshot.js";
import type { Store } from "./store.js";

/**
 * Up to `limit` nodes whose key or label holds `query`, ignoring case: keys
 * that end with it first, then labels that hold it as a whole word, then
 * labels that hold it, then keys that hold it, each group by key.
 */
export function search(store: Store, query: string, limit: number): Node[] {
  const wanted = query.trim().toLowerCase();
  if (wanted === "") return [];
  const word = new RegExp(`(^|[^a-z0-9_])${literally(wanted)}($|[^a-z0-9_])`);
  const ranked: [number, Node][] = [];
  for (const node of store.nodes) {
    const label = node.label.toLowerCase();
    const key = node.key.toLowerCase();
    const rank = key.endsWith(wanted)
      ? 0
      : word.test(label)
        ? 1
        : label.includes(wanted)
          ? 2
          : key.includes(wanted)
            ? 3
            : null;
    if (rank !== null) ranked.push([rank, node]);
  }
  // The nodes come sorted by key, and the sort keeps their order in a rank.
  return ranked
    .sort(([a], [b]) => a - b)
    .slice(0, limit)
    .map(([, node]) => node);
}

/** `text` with every character a regular expression gives a meaning escaped. */
function literally(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
