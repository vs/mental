import { EventEmitter } from "node:events";
import { type FSWatcher, watch } from "node:fs";
import { setImmediate as nextTurn } from "node:timers/promises";
import { expect, test, vi } from "vitest";
import { awaitWatches, watchRepository } from "../desktop/files/watch.ts";
import { quitWithoutDisk } from "../desktop/quit.ts";

vi.mock("node:fs", { spy: true });

test("an app that quits closes no watch, which would block it while macOS is busy", async () => {
  const close = vi.fn();
  vi.mocked(watch).mockImplementation(
    () => Object.assign(new EventEmitter(), { close }) as unknown as FSWatcher,
  );
  const exit = vi.spyOn(process, "reallyExit").mockReturnValue();
  const follow = () => watchRepository("/", vi.fn(), vi.fn());
  const [first, second, last] = [follow(), follow(), follow()];
  first();
  second();
  await nextTurn();
  expect(close).toHaveBeenCalledOnce();

  const app = Object.assign(new EventEmitter(), {
    quit: vi.fn(),
    releaseSingleInstanceLock: vi.fn(),
  });
  quitWithoutDisk(
    app as unknown as Parameters<typeof quitWithoutDisk>[0],
    () => {
      last();
      return new Promise(() => {});
    },
  );
  app.emit("quit", {}, 0);
  // An answer that was under way still follows its repository.
  follow();
  awaitWatches();
  for (let turn = 0; turn < 5; turn += 1) await nextTurn();
  expect(close).toHaveBeenCalledOnce();
  expect(exit).toHaveBeenCalledOnce();
});
