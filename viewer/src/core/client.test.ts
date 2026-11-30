import { expect, test } from "vitest";
import type { Snapshot } from "../contract/snapshot.js";
import { coreClient, type WorkerLike } from "./client.js";
import { type Ask, CoreError, type Reply } from "./core.js";

const SNAPSHOT: Snapshot = { root: "shop", nodes: [], edges: [], sources: [] };

/** A worker whose replies the test sends by hand. */
function fakeWorker() {
  const asks: Ask[] = [];
  let onMessage: (event: MessageEvent<Reply>) => void = () => {};
  let onError: (event: ErrorEvent) => void = () => {};
  const worker: WorkerLike = {
    postMessage: (ask) => asks.push(ask),
    addEventListener: (
      type: "message" | "error",
      listener: ((event: MessageEvent<Reply>) => void) &
        ((event: ErrorEvent) => void),
    ) => {
      if (type === "message") {
        onMessage = listener;
      } else {
        onError = listener;
      }
    },
  };
  return {
    worker,
    asks,
    reply: (reply: Reply) =>
      onMessage(new MessageEvent("message", { data: reply })),
    fail: (message: string) => onError(new ErrorEvent("error", { message })),
  };
}

test("a reply resolves its own ask, whatever the order", async () => {
  const fake = fakeWorker();
  const build = coreClient(fake.worker);
  const first = build([{ path: "a", text: "1" }]);
  const second = build([]);
  expect(fake.asks.map((ask) => ask.id)).toEqual([1, 2]);
  expect(fake.asks[0]?.files).toEqual([{ path: "a", text: "1" }]);
  fake.reply({ id: 2, error: "the model has no build unit" });
  fake.reply({ id: 1, snapshot: SNAPSHOT });
  await expect(first).resolves.toEqual(SNAPSHOT);
  await expect(second).rejects.toEqual(
    new CoreError("the model has no build unit"),
  );
});

test("a reply to no ask is dropped", async () => {
  const fake = fakeWorker();
  const build = coreClient(fake.worker);
  fake.reply({ id: 9, snapshot: SNAPSHOT });
  const pending = build([]);
  fake.reply({ id: 1, snapshot: SNAPSHOT });
  await expect(pending).resolves.toEqual(SNAPSHOT);
});

test("a worker that fails rejects every ask with the fix", async () => {
  const fake = fakeWorker();
  const build = coreClient(fake.worker);
  const asks = [build([]), build([])];
  fake.fail("WebAssembly.instantiate(): expected magic word");
  for (const ask of asks) {
    await expect(ask).rejects.toThrow(
      "the viewer's core did not start: WebAssembly.instantiate(): expected magic word; reload the page, and if it fails again, rebuild the viewer with `mise run viewer`",
    );
  }
  fake.reply({ id: 1, snapshot: SNAPSHOT });
});
