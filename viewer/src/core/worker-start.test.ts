import { expect, test, vi } from "vitest";

/** The worker's global scope, as far as the worker uses it. */
const scope = vi.hoisted(() => {
  const posted: unknown[] = [];
  const listeners: ((event: { data: unknown }) => Promise<void>)[] = [];
  Object.assign(globalThis, {
    addEventListener: (
      _type: "message",
      listener: (event: { data: unknown }) => Promise<void>,
    ) => listeners.push(listener),
    postMessage: (message: unknown) => posted.push(message),
  });
  return { posted, listeners };
});

// A stale or partial build: the core's module does not fetch or compile.
vi.mock("./pkg/mentaldbg.js", () => ({
  default: () => Promise.reject(new TypeError("Failed to fetch")),
}));

import "./worker.js";

test("a core that does not start answers every ask with why and what to run", async () => {
  const listener = scope.listeners[0];
  await listener?.({ data: { id: 7, files: [] } });
  await listener?.({ data: { id: 8, files: [] } });
  expect(scope.posted).toEqual(
    [7, 8].map((id) => ({
      id,
      error:
        "the viewer's core did not start (TypeError: Failed to fetch); rebuild the viewer with `mise run viewer` and reload the page",
    })),
  );
});
