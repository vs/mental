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

/** ELK in a worker of its own, as the viewer runs it. */
export function browserElk(): Engine {
  return new ELK({ workerFactory: () => new Worker(elkWorker) });
}
