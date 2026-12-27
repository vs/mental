import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { readdirSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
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
import { exitWithoutDisk, quitWithoutDisk } from "../desktop/quit.ts";
import { makeFixture } from "./support/fixture.ts";
import { REAL_SYSTEM_MS, SYSTEM_WAIT } from "./support/limits.ts";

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

/** An app that quits as Electron does: `will-quit` can hold it back. */
function quittingApp() {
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
  await vi.advanceTimersByTimeAsync(50);
  expect(wrote).toEqual([false]);
  expect(await readFile(path, "utf8")).toBe("new");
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
  quitWithoutDisk(app, async () => {});
  setInterval(() => {}, 1_000);
  writeAtomically(${JSON.stringify(path)}, "n".repeat(${length}));
  app.quit();`;

test("a process that quits as it starts to write leaves the file whole", async () => {
  vi.useRealTimers();
  const fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
  const folder = join(fixture.root, "kept");
  const path = join(folder, "a.json");
  await writeAtomically(path, "old");
  const length = 20_000_000;
  const script = quitsWhileWriting(path, length);
  const args = ["--input-type=module", "-e", script];
  const { status, stderr } = spawnSync(process.execPath, args, {
    encoding: "utf8",
    timeout: 20_000,
  });
  expect({ status, stderr }).toEqual({ status: 7, stderr: "" });
  expect(readdirSync(folder)).toEqual(["a.json"]);
  expect(await readFile(path, "utf8")).toBe("n".repeat(length));
});

/** An app that couldn't start, whose box the user has read. */
function failedApp() {
  const app = { exit: vi.fn() };
  const stop = vi.fn(async () => {});
  const ended = exitWithoutDisk(
    app as unknown as Parameters<typeof exitWithoutDisk>[0],
    stop,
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
