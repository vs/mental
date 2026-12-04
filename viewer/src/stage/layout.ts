import ELK, { type ElkNode } from "elkjs/lib/elk-api.js";
import elkWorker from "elkjs/lib/elk-worker.min.js?url";
import type { Layout } from "./scene.js";

/** What lays a graph out: ELK, in a worker or in the same thread. */
export type Engine = {
  layout(graph: ElkNode): Promise<ElkNode>;
  terminateWorker(): void;
};

/**
 * A layout that gives up after `timeoutMs`: the engine is stopped, a new one
 * started for the next graph, and the graph's layout rejects.
 */
export function elkLayout(timeoutMs: number, start: () => Engine): Layout {
  let engine = start();
  return (graph) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        engine.terminateWorker();
        engine = start();
        reject(new Error(`the layout took longer than ${timeoutMs / 1000} s`));
      }, timeoutMs);
      engine.layout(graph).then(
        (laid) => {
          clearTimeout(timer);
          resolve(laid);
        },
        (error: unknown) => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
}

/** The prefix of a kept layout's name on the shelf; its graph's digest follows. */
const KEPT = "mental.layout.";

/**
 * `layout`, keeping each layout it makes on `shelf`, the page's local
 * storage, under its graph's digest: after a reload, or a rebuild that left
 * a container as it was, the container is not laid out again. A graph asked
 * for again while it is being laid out is laid out once.
 */
export function keptLayout(layout: Layout, shelf: Storage): Layout {
  const running = new Map<string, Promise<ElkNode>>();
  const lay = async (text: string, graph: ElkNode) => {
    const name = KEPT + (await digest(text));
    const kept = read(shelf, name, graph.id);
    if (kept !== null) return kept;
    const laid = await layout(graph);
    keep(shelf, name, JSON.stringify(laid));
    return laid;
  };
  return (graph) => {
    const text = JSON.stringify(graph);
    const known = running.get(text);
    if (known !== undefined) return known;
    const laying = lay(text, graph).finally(() => running.delete(text));
    running.set(text, laying);
    return laying;
  };
}

async function digest(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

/** The layout kept under `name`; one that does not read is dropped. */
function read(shelf: Storage, name: string, id: string): ElkNode | null {
  const text = shelf.getItem(name);
  if (text === null) return null;
  const value = parsed(text);
  if (isLayoutOf(value, id)) return value;
  shelf.removeItem(name);
  return null;
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

/**
 * The shelf is outside input, but only `keep` writes these names: a value
 * with the graph's id is what ELK gave, and `containerOf` checks the rest.
 */
function isLayoutOf(value: unknown, id: string): value is ElkNode {
  return (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    value.id === id
  );
}

/** Keeps `text` under `name`; a full shelf drops the kept layouts first, and one too big is not kept. */
function keep(shelf: Storage, name: string, text: string): void {
  const stored = () => {
    try {
      shelf.setItem(name, text);
      return true;
    } catch (error) {
      if (error instanceof DOMException && error.name === "QuotaExceededError")
        return false;
      throw error;
    }
  };
  if (stored()) return;
  const names = Array.from({ length: shelf.length }, (_, at) => shelf.key(at));
  for (const old of names.filter((name) => name !== null)) {
    if (old.startsWith(KEPT)) shelf.removeItem(old);
  }
  stored();
}

/** ELK in a worker of its own, as the viewer runs it. */
export function browserElk(): Engine {
  return new ELK({ workerFactory: () => new Worker(elkWorker) });
}
