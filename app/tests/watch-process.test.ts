import { fork } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { text } from "node:stream/consumers";
import * as fc from "fast-check";
import {
  afterEach,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { awaitWatches, watchRepository } from "../desktop/files/watch.ts";
import { command } from "../desktop/files/watch-messages.ts";
import { REAL_SYSTEM_MS } from "./support/limits.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

vi.mock("../desktop/files/watch.ts", { spy: true });

const PROCESS = "../desktop/files/watch-process.ts";

const GONE = { category: "not-found", message: "It is gone." } as const;

/** What the process hears, by the event it listens for. */
const listeners = new Map<unknown, (message?: unknown) => void>();
const send = vi.fn();
const said = () => send.mock.calls.map(([message]) => message);
const { send: own } = process;

/** Has this process an app that it can send to, or none. */
function sendWith(given: typeof process.send): void {
  Object.assign(process, { send: given });
}

beforeEach(() => {
  vi.resetModules();
  listeners.clear();
  send.mockReset();
  vi.mocked(watchRepository).mockReset();
  vi.mocked(awaitWatches).mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
  sendWith(own);
});

/** Runs the process's program in this one, with a stand-in for the app. */
async function started() {
  vi.spyOn(process, "on").mockImplementation((event, listener) => {
    listeners.set(event, listener as never);
    return process;
  });
  sendWith(send);
  await import(PROCESS);
  vi.mocked(process.on).mockRestore();
  sendWith(own);
  // The program has its own copy of each module.
  const { Failure } = await import("../desktop/failure.ts");
  return {
    ask: (message: unknown) => listeners.get("message")?.(message),
    gone: new Failure(GONE),
  };
}

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

test("each watch is answered once it is at work, and all are waited for once", async () => {
  const { ask, gone } = await started();
  const stop = vi.fn();
  vi.mocked(watchRepository).mockReturnValue(stop);
  for (const watch of [1, 2, 3]) {
    ask({ kind: "follow", watch, path: `/${watch}` });
  }
  const handled = { kind: "handled" };
  expect(said()).toEqual([handled, handled, handled]);
  vi.mocked(stop).mockImplementationOnce(() => {
    expect(said()).toHaveLength(3);
  });
  ask({ kind: "stop", watch: 2 });
  expect(stop).toHaveBeenCalledOnce();
  expect(said().slice(3)).toEqual([handled]);
  vi.mocked(awaitWatches).mockImplementationOnce(() => {
    vi.mocked(watchRepository).mock.calls[2]?.[2](gone);
  });
  await nextTurn();
  expect(said().slice(4)).toEqual([
    { kind: "ended", watch: 3, error: GONE },
    { kind: "started", watch: 1 },
  ]);
  vi.mocked(watchRepository).mock.calls[0]?.[1](["a"]);
  expect(said().at(-1)).toEqual({ kind: "changed", watch: 1, paths: ["a"] });
});

test("a folder that can't be watched is answered with why", async () => {
  const { ask, gone } = await started();
  vi.mocked(watchRepository).mockImplementationOnce(() => {
    throw gone;
  });
  ask({ kind: "follow", watch: 1, path: "/gone" });
  await nextTurn();
  expect(said()).toEqual([
    { kind: "ended", watch: 1, error: GONE },
    { kind: "handled" },
  ]);
  ask({ kind: "stop", watch: 1 });
  expect(said().slice(2)).toEqual([{ kind: "handled" }]);
});

test("a check is only answered", async () => {
  const { ask } = await started();
  ask({ kind: "check" });
  await nextTurn();
  expect(said()).toEqual([{ kind: "handled" }]);
  expect(watchRepository).not.toHaveBeenCalled();
});

test("a command that doesn't fit ends the process", async () => {
  const { ask } = await started();
  const broken = fc
    .oneof(
      fc.jsonValue(),
      fc.record({
        kind: fc.constantFrom("follow", "stop", "check"),
        watch: fc.jsonValue(),
        path: fc.jsonValue(),
      }),
    )
    .filter((message) => !command.safeParse(message).success);
  await fc.assert(
    fc.asyncProperty(broken, async (message) => {
      expect(() => ask(message)).toThrow();
    }),
  );
  expect(watchRepository).not.toHaveBeenCalled();

  const real = startReal();
  real.send({ kind: "follow" });
  expect(await once(real, "exit")).toEqual([1, null]);
});

function startReal() {
  const real = fork(join(import.meta.dirname, PROCESS), [], {
    env: {},
    execArgv: [],
    stdio: ["ignore", "ignore", "pipe", "ipc"],
  });
  onTestFinished(() => void real.kill("SIGKILL"));
  return real;
}

test("an answer to an app that is gone ends the process without an error", async () => {
  const real = startReal();
  real.send({ kind: "stop", watch: 1 });
  await once(real, "message");
  real.kill("SIGSTOP");
  real.send({ kind: "stop", watch: 1 });
  real.disconnect();
  const errors = text(real.stderr as Readable);
  real.kill("SIGCONT");
  expect(await once(real, "exit")).toEqual([null, "SIGKILL"]);
  expect(await errors).toBe("");
});

test("the process kills itself once the app is gone", async () => {
  await started();
  const kill = vi.spyOn(process, "kill").mockReturnValue(true);
  listeners.get("disconnect")?.();
  expect(kill).toHaveBeenCalledExactlyOnceWith(process.pid, "SIGKILL");
});

test("the process says that only the app starts it", async () => {
  sendWith(undefined);
  await expect(import(PROCESS)).rejects.toThrow("Start the app instead.");
});
