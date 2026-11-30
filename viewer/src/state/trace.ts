import type { Key, Store } from "./store.js";

/**
 * What leads to `key` (`up`) or what it leads to (`down`), following edges
 * from step to step: both ends of every edge on the way, with the nodes they
 * lie under.
 */
export function related(
  store: Store,
  key: Key,
  direction: "up" | "down",
): ReadonlySet<Key> {
  const [step, far] =
    direction === "up"
      ? ([store.into, "from"] as const)
      : ([store.out, "to"] as const);
  const ends = new Set<Key>([key]);
  const followed = new Set<Key>([key]);
  const waiting = [key];
  for (let at = waiting.pop(); at !== undefined; at = waiting.pop()) {
    for (const edge of step(at)) {
      ends.add(edge.from);
      ends.add(edge.to);
      if (!followed.has(edge[far])) {
        followed.add(edge[far]);
        waiting.push(edge[far]);
      }
    }
  }
  const all = new Set(ends);
  for (const end of ends) {
    for (const ancestor of store.ancestors(end)) all.add(ancestor);
  }
  return all;
}
