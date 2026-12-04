import { expect, test, vi } from "vitest";
import { coreModule, project } from "../../tests/reference.js";
import { startCore } from "./core.js";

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

// The glue's `init` fetches the module by URL; here the core starts from its
// bytes, as in the other tests.
vi.mock("./pkg/mentaldbg.js", async (original) => ({
  ...(await original<typeof import("./pkg/mentaldbg.js")>()),
  default: () => Promise.resolve(startCore(coreModule())),
}));

import "./worker.js";

test("the worker answers each ask once the core has started", async () => {
  expect(scope.listeners).toHaveLength(1);
  const listener = scope.listeners[0];
  await listener?.({ data: { id: 3, files: project("report-jobs") } });
  await listener?.({ data: { id: 4, files: [] } });
  expect(scope.posted).toMatchObject([
    { id: 3, snapshot: { root: "reports" } },
    {
      id: 4,
      error:
        "the model has no `.mental/model/format.json`; run `mentalc build` to write the model again",
    },
  ]);
});
