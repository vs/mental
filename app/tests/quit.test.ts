import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import {
  afterEach,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { isWriting, writeAtomically } from "../desktop/files/atomic.ts";
import { endPrograms, startLasting } from "../desktop/programs.ts";
import {
  type AskWhenStuck,
  exitWithoutDisk,
  quitWithoutDisk,
} from "../desktop/quit.ts";
import { WorkspaceStore } from "../desktop/workspaces.ts";
import { makeFixture } from "./support/fixture.ts";
import { REAL_SYSTEM_MS, SYSTEM_WAIT } from "./support/limits.ts";

vi.mock("node:fs/promises", { spy: true });

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

const resources = vi.spyOn(process, "getActiveResourcesInfo");
const kill = vi.spyOn(process, "kill");
const exit = vi.spyOn(process, "reallyExit");
const said = vi.spyOn(console, "error");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  resources.mockReturnValue(["PipeWrap", "Timeout"]);
  kill.mockReturnValue(true);
  exit.mockReturnValue();
  said.mockReturnValue();
});

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

const neverAsked: AskWhenStuck = async (paths) => {
  throw new Error(`Nobody should be asked about ${paths}.`);
};

/** An app that quits as Electron does: `will-quit` can hold it back. */
function quittingApp(askWhenStuck: AskWhenStuck = neverAsked) {
  const stop = vi.fn(async () => {});
  const releaseSingleInstanceLock = vi.fn();
  const quit = vi.fn(() => {
    const preventDefault = vi.fn();
    app.emit("will-quit", { preventDefault });
    if (preventDefault.mock.calls.length === 0) app.emit("quit", {}, 7);
  });
  const app = Object.assign(new EventEmitter(), {
    quit,
    releaseSingleInstanceLock,
  });
  quitWithoutDisk(
    app as unknown as Parameters<typeof quitWithoutDisk>[0],
    stop,
    askWhenStuck,
  );
  return { app, stop };
}

test("an app that waits for no disk quits at once", async () => {
  const { app, stop } = quittingApp();
  app.quit();
  expect(exit).toHaveBeenCalledExactlyOnceWith(7);
  expect(stop).toHaveBeenCalledOnce();
  expect(said).not.toHaveBeenCalled();
  expect(exit).toHaveBeenCalledAfter(stop);
  expect(exit).toHaveBeenCalledAfter(app.releaseSingleInstanceLock);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(kill).not.toHaveBeenCalled();
});

test.each(["FSReqPromise", "FSReqCallback", "CloseReq"])(
  "an app whose disk still answers a %s quits by itself then",
  async (request) => {
    const { app, stop } = quittingApp();
    resources.mockReturnValue([request]);
    app.quit();
    app.quit();
    expect(stop).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1_900);
    expect(exit).not.toHaveBeenCalled();
    resources.mockReturnValue([]);
    await vi.advanceTimersByTimeAsync(100);
    expect(exit).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(kill).not.toHaveBeenCalled();
  },
);

test("an app that asks the disk again as it quits is waited for again", async () => {
  const { app } = quittingApp();
  const asked = ["FSReqPromise"];
  resources.mockReturnValueOnce(asked).mockReturnValueOnce(asked);
  resources.mockReturnValueOnce([]).mockReturnValueOnce(asked);
  resources.mockReturnValue([]);
  app.quit();
  await vi.advanceTimersByTimeAsync(200);
  expect(exit).toHaveBeenCalledOnce();
  expect(kill).not.toHaveBeenCalled();
});

test("an app whose disk never answers ends itself after 2 s", async () => {
  const { app, stop } = quittingApp();
  const asked = ["FSReqPromise", "CloseReq", "FSReqPromise"];
  resources.mockReturnValue(["Timeout", ...asked]);
  const stopsAtKill: number[] = [];
  kill.mockImplementation(() => {
    stopsAtKill.push(stop.mock.calls.length);
    return true;
  });
  app.quit();
  await vi.advanceTimersByTimeAsync(1_900);
  expect(kill).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(200);
  expect(kill).toHaveBeenCalledWith(process.pid, "SIGKILL");
  expect(exit).not.toHaveBeenCalled();
  expect(stopsAtKill[0]).toBe(2);
  expect(said).toHaveBeenCalledWith(
    "Mental ended its own process, since disk requests were still open after 2 s (FSReqPromise, CloseReq). If an added folder is on a network or an external disk, check that disk.",
  );
  expect(said).toHaveBeenCalledBefore(kill);
});

/** An app that quits while a program of it runs, until `end` is called. */
async function quittingWithProgram(stopping?: () => Promise<void>) {
  const { app, stop } = quittingApp();
  const program = await startLasting("/bin/sleep", ["60"], { cwd: "/" });
  onTestFinished(endPrograms);
  kill.mockReset();
  const over = Promise.withResolvers<void>();
  stop.mockImplementation(stopping ?? (() => over.promise));
  app.quit();
  const end = async () => {
    program.end();
    await program.ended;
    over.resolve();
  };
  return { stop, end };
}

test("an app quits once its programs have ended", async () => {
  const { stop, end } = await quittingWithProgram();
  await vi.advanceTimersByTimeAsync(4_900);
  expect(exit).not.toHaveBeenCalled();
  expect(stop).toHaveBeenCalledOnce();
  await end();
  await vi.advanceTimersByTimeAsync(50);
  expect(exit).toHaveBeenCalledOnce();
  expect(said).not.toHaveBeenCalled();
});

test("an app whose programs don't end quits after 5 s, and ends them", async () => {
  const { stop } = await quittingWithProgram();
  await vi.advanceTimersByTimeAsync(5_200);
  expect(stop).toHaveBeenCalledTimes(2);
  expect(exit).toHaveBeenCalledAfter(stop);
});

const STOP_FAILED =
  "Mental couldn't end all of its work: Error: broken. If a program that it started still runs, end it in Activity Monitor.";
const broken = async () => {
  throw new Error("broken");
};

test("an app whose work can't be ended says why, and quits at once", async () => {
  const { stop } = await quittingWithProgram(broken);
  await vi.advanceTimersByTimeAsync(100);
  expect(stop).toHaveBeenCalledTimes(2);
  expect(exit).toHaveBeenCalledOnce();
  expect(said.mock.calls).toEqual([[STOP_FAILED], [STOP_FAILED]]);
});

test("an app whose work can't be ended still ends itself", async () => {
  const { app, stop } = quittingApp();
  stop.mockImplementation(broken);
  resources.mockReturnValue(["FSReqPromise"]);
  app.quit();
  await vi.advanceTimersByTimeAsync(2_100);
  expect(kill).toHaveBeenCalledWith(process.pid, "SIGKILL");
  expect(said).toHaveBeenCalledWith(STOP_FAILED);
});

test("an app that was blocked hears its disk before it ends itself", async () => {
  const { app } = quittingApp();
  resources.mockReturnValue(["FSReqPromise"]);
  app.quit();
  const now = performance.now.bind(performance);
  const clock = vi.spyOn(performance, "now");
  onTestFinished(() => clock.mockRestore());
  clock.mockImplementation(() => now() + 10_000);
  await vi.advanceTimersByTimeAsync(100);
  expect(kill).not.toHaveBeenCalled();
  resources.mockReturnValue([]);
  await vi.advanceTimersByTimeAsync(50);
  expect(exit).toHaveBeenCalledOnce();
});

test("an app never ends itself while it writes a file", async () => {
  const fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
  const path = join(fixture.root, "kept.json");
  const { app } = quittingApp();
  resources.mockReturnValue(["FSReqPromise"]);
  const written = writeAtomically(path, "new");
  const wrote: boolean[] = [];
  kill.mockImplementation(() => {
    wrote.push(isWriting());
    return true;
  });
  app.quit();
  expect(isWriting()).toBe(true);
  vi.advanceTimersByTime(10_000);
  await written;
  await vi.advanceTimersByTimeAsync(1_900);
  expect(wrote).toEqual([]);
  await vi.advanceTimersByTimeAsync(200);
  expect(wrote[0]).toBe(false);
  expect(await readFile(path, "utf8")).toBe("new");
});

/** The path is that of a file to save meanwhile. */
async function quitWhileReading(): Promise<string> {
  const fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
  const { app } = quittingApp();
  resources.mockReturnValue(["FSReqPromise"]);
  app.quit();
  return join(fixture.root, "kept.json");
}

test("each save gives the disk 2 s more, however short it is", async () => {
  const path = await quitWhileReading();
  for (const text of ["one", "two"]) {
    await vi.advanceTimersByTimeAsync(1_900);
    await writeAtomically(path, text);
  }
  await vi.advanceTimersByTimeAsync(1_900);
  expect(kill).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(200);
  expect(kill).toHaveBeenCalledWith(process.pid, "SIGKILL");
});

test("an app that reads after a save leaves no timer behind", async () => {
  const path = await quitWhileReading();
  await writeAtomically(path, "new");
  await vi.advanceTimersByTimeAsync(50);
  expect(exit).not.toHaveBeenCalled();
  resources.mockReturnValue([]);
  await vi.advanceTimersByTimeAsync(50);
  expect(exit).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

test("a quit asked for while a written file is closed keeps the new text", async () => {
  vi.useRealTimers();
  resources.mockReset();
  const fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
  const folder = join(fixture.root, "kept");
  const { app } = quittingApp();
  const left: { files: string[]; text: string }[] = [];
  exit.mockImplementation(() => {
    const files = readdirSync(folder);
    left.push({ files, text: readFileSync(join(folder, "a.json"), "utf8") });
  });
  await writeAtomically(join(folder, "a.json"), "old");
  const written = writeAtomically(join(folder, "a.json"), "new");
  const isClosing = () => {
    const names = process.getActiveResourcesInfo();
    return names.includes("CloseReq") && !names.includes("FSReqPromise");
  };
  while (isWriting() && !isClosing()) await nextTurn();
  expect(isWriting()).toBe(true);
  app.quit();
  await written;
  await expect.poll(() => exit, SYSTEM_WAIT).toHaveBeenCalledOnce();
  expect(left).toEqual([{ files: ["a.json"], text: "new" }]);
});

test("a write holds the app back, whatever Node calls its requests", async () => {
  const fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
  const { app } = quittingApp();
  resources.mockReturnValue([]);
  const written = writeAtomically(join(fixture.root, "kept.json"), "new");
  app.quit();
  expect(exit).not.toHaveBeenCalled();
  await written;
  await vi.advanceTimersByTimeAsync(50);
  expect(exit).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

test("a failed write doesn't keep the app from ending itself", async () => {
  const { app } = quittingApp();
  resources.mockReturnValue(["FSReqPromise"]);
  await expect(writeAtomically("/dev/null/kept.json", "")).rejects.toThrow();
  app.quit();
  await vi.advanceTimersByTimeAsync(2_100);
  expect(kill).toHaveBeenCalledWith(process.pid, "SIGKILL");
});

/** A program that begins to write a file, and quits in the same moment. */
const quitsWhileWriting = (path: string, length: number) => `
  import { EventEmitter } from "node:events";
  import { writeAtomically } from "${join(import.meta.dirname, "../desktop/files/atomic.ts")}";
  import { quitWithoutDisk } from "${join(import.meta.dirname, "../desktop/quit.ts")}";
  const app = new EventEmitter();
  app.releaseSingleInstanceLock = () => {};
  app.quit = () => {
    let isHeld = false;
    app.emit("will-quit", { preventDefault: () => { isHeld = true; } });
    if (!isHeld) app.emit("quit", {}, 7);
  };
  quitWithoutDisk(app, async () => {}, async () => "wait");
  setInterval(() => {}, 1_000);
  writeAtomically(${JSON.stringify(path)}, "n".repeat(${length}));
  app.quit();`;

/** A file with old text that a process of its own saves again. */
async function savedBefore() {
  vi.useRealTimers();
  const fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
  const folder = join(fixture.root, "kept");
  const path = join(folder, "a.json");
  await writeAtomically(path, "old");
  return { folder, path, pipe: join(fixture.root, "pipe") };
}

const runScript = (script: string) =>
  spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    encoding: "utf8",
    timeout: 20_000,
  });

test("a process that quits as it starts to write leaves the file whole", async () => {
  const { folder, path } = await savedBefore();
  const length = 20_000_000;
  const { status, stderr } = runScript(quitsWhileWriting(path, length));
  expect({ status, stderr }).toEqual({ status: 7, stderr: "" });
  expect(readdirSync(folder)).toEqual(["a.json"]);
  expect(await readFile(path, "utf8")).toBe("n".repeat(length));
});

/** An app that couldn't start, whose box the user has read. */
function failedApp(askWhenStuck: AskWhenStuck = neverAsked) {
  const app = { exit: vi.fn() };
  const stop = vi.fn(async () => {});
  const ended = exitWithoutDisk(
    app as unknown as Parameters<typeof exitWithoutDisk>[0],
    stop,
    askWhenStuck,
  );
  return { app, stop, ended };
}

test("a failed app that waits for no disk ends at once", async () => {
  const { app, ended } = failedApp();
  await ended;
  expect(app.exit).toHaveBeenCalledExactlyOnceWith(1);
  expect(kill).not.toHaveBeenCalled();
});

test("a failed app whose disk never answers ends its own process", async () => {
  resources.mockReturnValue(["FSReqPromise"]);
  const { app, stop } = failedApp();
  expect(stop).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1_950);
  expect(kill).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(100);
  expect(kill).toHaveBeenCalledWith(process.pid, "SIGKILL");
  expect(app.exit).not.toHaveBeenCalled();
  expect(said).toHaveBeenCalledBefore(kill);
});

/** Writes "new" over "old" in a file each, until `finish` lets one end. */
async function stuckWrites(...names: string[]) {
  const fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
  const folder = join(fixture.root, "kept");
  const files = [];
  for (const name of names) {
    const path = join(folder, name);
    await writeAtomically(path, "old");
    const { promise, resolve } = Promise.withResolvers<void>();
    const { promise: begun, resolve: begin } = Promise.withResolvers<void>();
    vi.mocked(writeFile).mockImplementationOnce(async (beside, text) => {
      begin();
      await promise;
      writeFileSync(beside as string, text as string);
    });
    const written = writeAtomically(path, "new");
    await begun;
    const finish = async () => {
      resolve();
      await written;
    };
    onTestFinished(finish);
    files.push({ path, finish });
  }
  return files;
}

/** Someone who is asked, and answers when the test says so. */
function askedOnQuit() {
  const answers: ((answer: "wait" | "quit") => void)[] = [];
  const ask = vi.fn<AskWhenStuck>((_paths, signal) => {
    const { promise, resolve } = Promise.withResolvers<"wait" | "quit">();
    signal.addEventListener("abort", () => resolve("wait"));
    answers.push(resolve);
    return promise;
  });
  const answer = async (given: "wait" | "quit") => {
    answers.at(-1)?.(given);
    await vi.advanceTimersByTimeAsync(0);
  };
  const paths = () => ask.mock.calls.map(([paths]) => paths);
  const isGone = () => ask.mock.lastCall?.[1].aborted;
  return { ask, answer, paths, isGone };
}

test("F23 asks about a stuck save", async () => {
  const [stuck] = await stuckWrites("a.json");
  assert(stuck);
  const { ask, answer, paths, isGone } = askedOnQuit();
  const { app, stop } = quittingApp(ask);
  app.quit();
  await vi.advanceTimersByTimeAsync(9_950);
  expect(ask).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(100);
  expect(paths()).toEqual([[stuck.path]]);

  app.quit();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(ask).toHaveBeenCalledOnce();
  await answer("wait");
  await vi.advanceTimersByTimeAsync(9_950);
  expect(ask).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(100);
  expect(paths()).toEqual([[stuck.path], [stuck.path]]);
  expect(kill).not.toHaveBeenCalled();
  expect(said).not.toHaveBeenCalled();

  const stops = stop.mock.calls.length;
  await answer("quit");
  expect(kill).toHaveBeenCalledExactlyOnceWith(process.pid, "SIGKILL");
  expect(stop).toHaveBeenCalledTimes(stops + 1);
  expect(said).toHaveBeenCalledExactlyOnceWith(
    `Mental ended its own process, as you chose while it was still saving ${stuck.path}. Every change that wasn't saved is lost, and what was saved before stays.`,
  );
  expect(said).toHaveBeenCalledBefore(kill);
  expect(readFileSync(stuck.path, "utf8")).toBe("old");

  await vi.advanceTimersByTimeAsync(10_100);
  expect(ask).toHaveBeenCalledTimes(3);
  expect(isGone()).toBe(false);
  await stuck.finish();
  await vi.advanceTimersByTimeAsync(100);
  expect(isGone()).toBe(true);
  expect(exit).toHaveBeenCalledExactlyOnceWith(7);
  expect(readFileSync(stuck.path, "utf8")).toBe("new");
  expect(kill).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

test("a save that ends within 10 s is never asked about", async () => {
  const [stuck] = await stuckWrites("a.json");
  const { app } = quittingApp();
  app.quit();
  await vi.advanceTimersByTimeAsync(9_900);
  await stuck?.finish();
  await vi.advanceTimersByTimeAsync(50);
  expect(exit).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(said).not.toHaveBeenCalled();
});

test("nothing is asked while the disk only reads after a long save", async () => {
  const [stuck] = await stuckWrites("a.json");
  const { ask } = askedOnQuit();
  const { app } = quittingApp(ask);
  resources.mockReturnValue(["FSReqPromise"]);
  app.quit();
  await vi.advanceTimersByTimeAsync(9_000);
  await stuck?.finish();
  await vi.advanceTimersByTimeAsync(1_500);
  resources.mockReturnValue([]);
  await vi.advanceTimersByTimeAsync(50);
  expect(exit).toHaveBeenCalledOnce();
  expect(ask).not.toHaveBeenCalled();
  expect(kill).not.toHaveBeenCalled();
});

test("a change that waits behind a stuck save is saved before the quit", async () => {
  const fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
  const store = new WorkspaceStore(fixture.root);
  const [one, other] = [await store.create("A"), await store.create("B")];
  const disk = Promise.withResolvers<void>();
  const slow = Promise.withResolvers<void>();
  const { promise: isReading, resolve: read } = Promise.withResolvers<void>();
  vi.mocked(writeFile).mockImplementationOnce(async (beside, text) => {
    vi.mocked(readFile).mockImplementationOnce(async (path, options) => {
      read();
      await slow.promise;
      return readFile(path, options);
    });
    await disk.promise;
    writeFileSync(beside as string, text as string);
  });
  const changes = [store.rename(one.id, "A2"), store.rename(other.id, "B2")];
  await vi.waitFor(() => expect(isWriting()).toBe(true), SYSTEM_WAIT);
  const { ask, answer } = askedOnQuit();
  const { app } = quittingApp(ask);
  resources.mockReturnValue(["FSReqPromise"]);
  app.quit();
  await vi.advanceTimersByTimeAsync(10_050);
  await answer("wait");
  disk.resolve();
  await isReading;
  await vi.advanceTimersByTimeAsync(1_900);
  expect(isWriting()).toBe(false);
  slow.resolve();
  await Promise.all(changes);
  resources.mockReturnValue([]);
  await vi.advanceTimersByTimeAsync(50);
  expect(exit).toHaveBeenCalledOnce();
  expect(kill).not.toHaveBeenCalled();
  const { found } = await store.list();
  expect(found.map(({ name }) => name)).toEqual(["A2", "B2"]);
});

test("a question names each stuck file, until none of them is stuck", async () => {
  const [one, other] = await stuckWrites("a.json", "b.json");
  assert(one && other);
  const { ask, paths, isGone } = askedOnQuit();
  const { app } = quittingApp(ask);
  app.quit();
  await vi.advanceTimersByTimeAsync(10_050);
  expect(paths()).toEqual([[one.path, other.path]]);
  await one.finish();
  await vi.advanceTimersByTimeAsync(100);
  expect(isGone()).toBe(false);
  await other.finish();
  await vi.advanceTimersByTimeAsync(100);
  expect(isGone()).toBe(true);
  expect(exit).toHaveBeenCalledOnce();
});

test("another file that gets stuck is asked about by its own name", async () => {
  const [one] = await stuckWrites("a.json");
  const { ask, paths, isGone } = askedOnQuit();
  const { app } = quittingApp(ask);
  app.quit();
  await vi.advanceTimersByTimeAsync(10_050);
  const [other] = await stuckWrites("b.json");
  await one?.finish();
  await vi.advanceTimersByTimeAsync(50);
  expect(isGone()).toBe(true);
  await vi.advanceTimersByTimeAsync(9_900);
  expect(ask).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(200);
  expect(paths()).toEqual([[one?.path], [other?.path]]);
});

test("an answer to quit that comes after the save asks about the next one", async () => {
  const [one] = await stuckWrites("a.json");
  const { promise, resolve } = Promise.withResolvers<"wait" | "quit">();
  const ask = vi.fn<AskWhenStuck>().mockResolvedValue("wait");
  ask.mockReturnValueOnce(promise);
  const { app } = quittingApp(ask);
  app.quit();
  await vi.advanceTimersByTimeAsync(10_050);
  await one?.finish();
  const [other] = await stuckWrites("b.json");
  resolve("quit");
  await vi.advanceTimersByTimeAsync(9_900);
  expect(ask).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(200);
  expect(ask.mock.lastCall?.[0]).toEqual([other?.path]);
  await other?.finish();
  await vi.advanceTimersByTimeAsync(50);
  expect(exit).toHaveBeenCalledOnce();
  expect(kill).not.toHaveBeenCalled();
  expect(said).not.toHaveBeenCalled();
});

test("an answer to quit that comes after the only save changes nothing", async () => {
  const [stuck] = await stuckWrites("a.json");
  const { ask, answer } = askedOnQuit();
  const { app } = quittingApp(ask);
  app.quit();
  await vi.advanceTimersByTimeAsync(10_050);
  await stuck?.finish();
  await answer("quit");
  await vi.advanceTimersByTimeAsync(50);
  expect(exit).toHaveBeenCalledOnce();
  expect(kill).not.toHaveBeenCalled();
});

test("a quit names only the files that are still stuck by then", async () => {
  const [one, other] = await stuckWrites("a.json", "b.json");
  assert(one && other);
  const { ask, answer } = askedOnQuit();
  quittingApp(ask).app.quit();
  await vi.advanceTimersByTimeAsync(10_050);
  await one.finish();
  await answer("quit");
  expect(kill).toHaveBeenCalledOnce();
  expect(said).toHaveBeenCalledOnce();
  expect(said.mock.lastCall?.[0]).toContain(other.path);
  expect(said.mock.lastCall?.[0]).not.toContain(one.path);
});

test("a file that is saved twice at once is named once", async () => {
  const [one] = await stuckWrites("a.json");
  assert(one);
  const again = Promise.withResolvers<void>();
  vi.mocked(writeFile).mockImplementationOnce(() => again.promise);
  const written = writeAtomically(one.path, "newer").catch(() => {});
  onTestFinished(async () => {
    again.resolve();
    await written;
  });
  const { ask, paths } = askedOnQuit();
  quittingApp(ask).app.quit();
  await vi.advanceTimersByTimeAsync(10_050);
  expect(paths()).toEqual([[one.path]]);
});

test("a question that can't be shown says why, and the app waits on", async () => {
  const [stuck] = await stuckWrites("a.json");
  const ask = vi.fn<AskWhenStuck>().mockRejectedValue(new Error("no screen"));
  const { app } = quittingApp(ask);
  app.quit();
  await vi.advanceTimersByTimeAsync(10_050);
  expect(said).toHaveBeenCalledExactlyOnceWith(
    `Mental couldn't ask whether to wait for the save of ${stuck?.path}: Error: no screen. It goes on waiting. If a network volume or a disk doesn't answer, connect it again or eject it.`,
  );
  await vi.advanceTimersByTimeAsync(10_050);
  expect(ask).toHaveBeenCalledTimes(2);
  expect(kill).not.toHaveBeenCalled();
  await stuck?.finish();
  await vi.advanceTimersByTimeAsync(50);
  expect(exit).toHaveBeenCalledOnce();
});

test("a failed app asks about a stuck save too", async () => {
  const [stuck] = await stuckWrites("a.json");
  const { ask, paths, isGone } = askedOnQuit();
  const { app, ended } = failedApp(ask);
  await vi.advanceTimersByTimeAsync(10_050);
  expect(paths()).toEqual([[stuck?.path]]);
  await stuck?.finish();
  await vi.advanceTimersByTimeAsync(100);
  await ended;
  expect(isGone()).toBe(true);
  expect(app.exit).toHaveBeenCalledExactlyOnceWith(1);
});

/** Its save stops half way at a pipe nobody writes to, and it quits then. */
const quitsWhileStuck = (path: string, pipe: string) => `
  import { EventEmitter } from "node:events";
  import fs from "node:fs";
  import { syncBuiltinESMExports } from "node:module";
  import { writeAtomically } from "${join(import.meta.dirname, "../desktop/files/atomic.ts")}";
  import { quitWithoutDisk } from "${join(import.meta.dirname, "../desktop/quit.ts")}";
  fs.promises.writeFile = async (beside, text) => {
    fs.writeFileSync(beside, text.slice(0, 1));
    await fs.promises.readFile(${JSON.stringify(pipe)});
  };
  syncBuiltinESMExports();
  const app = new EventEmitter();
  app.quit = () => app.emit("will-quit", { preventDefault: () => {} });
  const limits = { diskMs: 100, saveMs: 500 };
  quitWithoutDisk(app, async () => {}, async () => "quit", limits);
  writeAtomically(${JSON.stringify(path)}, "new");
  app.quit();`;

test("quitting without the last change leaves the old file whole", async () => {
  const { folder, path, pipe } = await savedBefore();
  execFileSync("mkfifo", [pipe], { timeout: 10_000 });
  const { signal, stderr } = runScript(quitsWhileStuck(path, pipe));
  expect(signal).toBe("SIGKILL");
  expect(stderr).toContain(`while it was still saving ${path}`);
  expect(await readFile(path, "utf8")).toBe("old");
  const others = readdirSync(folder).filter((name) => name !== "a.json");
  expect(others).toEqual([expect.stringMatching(/^a\.json\..+\.tmp$/)]);
});
