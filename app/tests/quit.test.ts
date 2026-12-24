import { EventEmitter } from "node:events";
import { readdirSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { setImmediate as nextTurn } from "node:timers/promises";
import { join } from "node:path";
import {
  afterEach,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { isWriting, writeAtomically } from "../desktop/files/atomic.ts";
import { exitWithoutDisk, quitWithoutDisk } from "../desktop/quit.ts";
import { makeFixture } from "./support/fixture.ts";
import { REAL_SYSTEM_MS } from "./support/limits.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

const resources = vi.spyOn(process, "getActiveResourcesInfo");
const kill = vi.spyOn(process, "kill");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "performance"] });
  resources.mockReturnValue(["PipeWrap", "Timeout"]);
  kill.mockReturnValue(true);
});

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

/** An app that quits as Electron does: `will-quit` can hold it back. */
function quittingApp() {
  const stop = vi.fn();
  const quit = vi.fn(() => {
    const preventDefault = vi.fn();
    app.emit("will-quit", { preventDefault });
    if (preventDefault.mock.calls.length === 0) app.emit("quit");
  });
  const app = Object.assign(new EventEmitter(), { quit });
  const ended = vi.fn();
  app.on("quit", ended);
  quitWithoutDisk(
    app as unknown as Parameters<typeof quitWithoutDisk>[0],
    stop,
  );
  return { app, stop, ended };
}

test("an app that waits for no disk quits at once", async () => {
  const { app, stop, ended } = quittingApp();
  app.quit();
  expect(ended).toHaveBeenCalledOnce();
  expect(stop).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(kill).not.toHaveBeenCalled();
});

test.each(["FSReqPromise", "FSReqCallback", "CloseReq"])(
  "an app whose disk still answers a %s quits by itself then",
  async (request) => {
    const { app, stop, ended } = quittingApp();
    resources.mockReturnValue([request]);
    app.quit();
    app.quit();
    expect(stop).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1_900);
    expect(ended).not.toHaveBeenCalled();
    resources.mockReturnValue([]);
    await vi.advanceTimersByTimeAsync(100);
    expect(ended).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(kill).not.toHaveBeenCalled();
  },
);

test("an app that asks the disk again as it quits is waited for again", async () => {
  const { app, ended } = quittingApp();
  const asked = ["FSReqPromise"];
  resources.mockReturnValueOnce(asked).mockReturnValueOnce(asked);
  resources.mockReturnValueOnce([]).mockReturnValueOnce(asked);
  resources.mockReturnValue([]);
  app.quit();
  await vi.advanceTimersByTimeAsync(200);
  expect(ended).toHaveBeenCalledOnce();
  expect(kill).not.toHaveBeenCalled();
});

test("an app whose disk never answers ends itself after 2 s", async () => {
  const { app, stop, ended } = quittingApp();
  resources.mockReturnValue(["FSReqPromise"]);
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
  expect(ended).not.toHaveBeenCalled();
  expect(stopsAtKill[0]).toBe(2);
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
  const { app, ended } = quittingApp();
  const left: { files: string[]; text: string }[] = [];
  app.on("quit", () => {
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
  await expect.poll(() => ended).toHaveBeenCalledOnce();
  expect(left).toEqual([{ files: ["a.json"], text: "new" }]);
});

test("a write holds the app back, whatever Node calls its requests", async () => {
  const fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
  const { app, ended } = quittingApp();
  resources.mockReturnValue([]);
  const written = writeAtomically(join(fixture.root, "kept.json"), "new");
  app.quit();
  expect(ended).not.toHaveBeenCalled();
  await written;
  await vi.advanceTimersByTimeAsync(50);
  expect(ended).toHaveBeenCalledOnce();
});

test("a failed write doesn't keep the app from ending itself", async () => {
  const { app } = quittingApp();
  resources.mockReturnValue(["FSReqPromise"]);
  await expect(writeAtomically("/dev/null/kept.json", "")).rejects.toThrow();
  app.quit();
  await vi.advanceTimersByTimeAsync(2_100);
  expect(kill).toHaveBeenCalledWith(process.pid, "SIGKILL");
});

/** An app that couldn't start, whose box the user has read. */
function failedApp() {
  const app = { exit: vi.fn() };
  const stop = vi.fn();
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
});
