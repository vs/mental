import type { Snapshot } from "../contract/snapshot.js";
import type { Source } from "../contract/project.js";
import { type Ask, CoreError, type Reply } from "./core.js";

/** What the client needs of a worker; a test hands it a fake. */
export type WorkerLike = {
  postMessage(ask: Ask): void;
  addEventListener(
    type: "message",
    listener: (event: MessageEvent<Reply>) => void,
  ): void;
  addEventListener(type: "error", listener: (event: ErrorEvent) => void): void;
};

/** Builds snapshots in `worker`, one ask at a time or many at once. */
export function coreClient(
  worker: WorkerLike,
): (files: readonly Source[]) => Promise<Snapshot> {
  const waiting = new Map<
    number,
    {
      resolve: (snapshot: Snapshot) => void;
      reject: (error: CoreError) => void;
    }
  >();
  let next = 0;
  worker.addEventListener("message", (event) => {
    const reply = event.data;
    const ask = waiting.get(reply.id);
    waiting.delete(reply.id);
    if ("error" in reply) {
      ask?.reject(new CoreError(reply.error));
    } else {
      ask?.resolve(reply.snapshot);
    }
  });
  worker.addEventListener("error", (event) => {
    const error = new CoreError(
      `the viewer's core did not start: ${event.message}; reload the page, and if it fails again, rebuild the viewer with \`mise run viewer\``,
    );
    for (const ask of waiting.values()) {
      ask.reject(error);
    }
    waiting.clear();
  });
  return (files) =>
    new Promise((resolve, reject) => {
      next += 1;
      waiting.set(next, { resolve, reject });
      worker.postMessage({ id: next, files });
    });
}
