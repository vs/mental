import {
  type ChildProcess,
  execFile,
  fork,
  spawnSync,
} from "node:child_process";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import { promisify } from "node:util";
import * as fc from "fast-check";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { Following } from "../desktop/files/follow.ts";
import { type Command, told } from "../desktop/files/watch-messages.ts";
import { makeFixture } from "./support/fixture.ts";
import { REAL_SYSTEM_MS, SYSTEM_WAIT } from "./support/limits.ts";
import { programWatchingWith, watchProgram } from "./support/watch-programs.ts";
import { systemError } from "./support/work-folder.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

vi.mock("node:child_process", { spy: true });

const MINUTE = 60_000;

/** A process that says only what the test has it say. */
class StandInProcess extends EventEmitter {
  connected = true;
  readonly asked: Command[] = [];
  readonly kill = vi.fn();

  send(command: Command): void {
    this.asked.push(command);
  }

  says(message: object): void {
    this.emit("message", message);
  }

  handles(count: number): void {
    for (let done = 0; done < count; done += 1) this.says({ kind: "handled" });
  }

  /** Handles a `follow` for each, and has their watches at work. */
  starts(...watches: number[]): void {
    this.handles(watches.length);
    for (const watch of watches) this.says({ kind: "started", watch });
  }

  /** Ends it as the system tells of it, and lets the app hear. */
  async ends(code: number | null, signal: string | null = null) {
    this.emit("exit", code, signal);
    await vi.advanceTimersByTimeAsync(0);
  }
}

let processes: StandInProcess[];

beforeEach(() => {
  processes = [];
  vi.mocked(fork).mockReset();
});

/** Follows folders with processes of the test's own, by the clock it sets. */
function standIns() {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  vi.mocked(fork).mockImplementation(() => {
    const started = new StandInProcess();
    processes.push(started);
    return started as never;
  });
  const app = new Following();
  onTestFinished(app.endFollowing);
  return { ...app, heard: hearing(app.follow) };
}

/** Follows a folder, and keeps what is told of it. */
const hearing = (follow: Following["follow"]) => (path: string) => {
  const calls: string[][] = [];
  const ended = vi.fn();
  const { started, stop } = follow(path, (paths) => calls.push(paths), ended);
  const settled = vi.fn();
  started.then(
    () => settled("started"),
    ({ message }) => settled(message),
  );
  return { calls, ended, settled, started, stop };
};

function latest(): StandInProcess {
  const process = processes.at(-1);
  if (!process) throw new Error("No process was started.");
  return process;
}

/** Follows a folder with the process that was started in the place of another. */
async function withSecondProcess() {
  const app = standIns();
  const followed = app.heard("/work");
  latest().starts(1);
  await latest().ends(1);
  return { ...app, ...followed };
}

const soon = () => vi.advanceTimersByTimeAsync(0);

test("one process follows every folder, each until it is stopped", async () => {
  const { heard } = standIns();
  const [one, two] = [heard("/one"), heard("/two")];
  expect(processes).toHaveLength(1);
  expect(latest().asked).toEqual([
    { kind: "follow", watch: 1, path: "/one" },
    { kind: "follow", watch: 2, path: "/two" },
  ]);
  latest().says({ kind: "started", watch: 1 });
  await soon();
  expect(one.settled).toHaveBeenCalledExactlyOnceWith("started");
  expect(two.settled).not.toHaveBeenCalled();
  latest().says({ kind: "started", watch: 2 });
  latest().says({ kind: "changed", watch: 1, paths: ["a", "b"] });
  expect(one.calls).toEqual([["a", "b"]]);

  one.stop();
  one.stop();
  expect(latest().asked.slice(2)).toEqual([{ kind: "stop", watch: 1 }]);
  latest().says({ kind: "changed", watch: 1, paths: ["c"] });
  latest().says({ kind: "ended", watch: 1, error: LOST });
  latest().handles(1);
  expect(one.calls).toEqual([["a", "b"]]);
  expect(one.ended).not.toHaveBeenCalled();
  expect(two.calls).toEqual([]);
});

const LOST = { category: "not-found", message: "It is gone." } as const;

test("a folder that can't be followed fails its start, and one lost later ends", async () => {
  const { heard } = standIns();
  const [never, lost] = [heard("/never"), heard("/lost")];
  latest().says({ kind: "started", watch: 2 });
  latest().says({ kind: "ended", watch: 1, error: LOST });
  latest().says({ kind: "ended", watch: 2, error: LOST });
  await expect(never.started).rejects.toMatchObject(LOST);
  expect(never.ended).not.toHaveBeenCalled();
  expect(lost.ended).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining(LOST),
  );
  never.stop();
  lost.stop();
  expect(latest().asked).toHaveLength(2);
});

test("a folder stopped before its watch started is waited for no longer", async () => {
  const { heard } = standIns();
  const { calls, settled, stop } = heard("/work");
  stop();
  await soon();
  expect(settled).toHaveBeenCalledExactlyOnceWith("started");
  latest().starts(1);
  latest().handles(1);
  expect(calls).toEqual([]);
});

test("a process that ends is started again, and what it followed is read anew", async () => {
  const { heard } = standIns();
  const [old, fresh, stopped] = [heard("/old"), heard("/new"), heard("/gone")];
  latest().says({ kind: "started", watch: 1 });
  stopped.stop();
  await latest().ends(1);
  expect(processes).toHaveLength(2);
  expect(latest().asked).toEqual([
    { kind: "follow", watch: 1, path: "/old" },
    { kind: "follow", watch: 2, path: "/new" },
  ]);
  expect(old.calls).toEqual([]);
  latest().says({ kind: "started", watch: 1 });
  latest().says({ kind: "started", watch: 2 });
  await soon();
  expect(old.calls).toEqual([[""]]);
  expect(fresh.calls).toEqual([]);
  expect(fresh.settled).toHaveBeenCalledExactlyOnceWith("started");
  for (const { ended } of [old, fresh]) expect(ended).not.toHaveBeenCalled();
});

test.each([
  [MINUTE - 1, 2],
  [MINUTE, 3],
  [MINUTE + 1, 3],
])(
  "a process that ends again after %s ms makes %s processes in all",
  async (ms, count) => {
    const { ended } = await withSecondProcess();
    latest().starts(1);
    await vi.advanceTimersByTimeAsync(ms);
    await latest().ends(1);
    expect(processes).toHaveLength(count);
    expect(ended).toHaveBeenCalledTimes(count === 2 ? 1 : 0);
  },
);

test("a process that ends twice in a row is started again only for a new request", async () => {
  const { heard } = standIns();
  const [followed, starting] = [heard("/followed"), heard("/starting")];
  latest().says({ kind: "started", watch: 1 });
  await latest().ends(1);
  await latest().ends(null, "SIGBUS");
  const message =
    "The app no longer follows the changes in /followed: the process that watches folders failed, and so did the one started in its place, since it ended with SIGBUS. Open the repository again to try once more; if that doesn't help, restart the app.";
  expect(followed.ended).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ category: "unavailable", message }),
  );
  expect(starting.ended).not.toHaveBeenCalled();
  expect(starting.settled).toHaveBeenCalledExactlyOnceWith(
    message.replace("/followed", "/starting"),
  );
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(10 * MINUTE);
  expect(processes).toHaveLength(2);

  const again = heard("/followed");
  expect(processes).toHaveLength(3);
  latest().starts(3);
  await soon();
  expect(again.settled).toHaveBeenCalledExactlyOnceWith("started");
});

test("a new request after a give-up has two processes again", async () => {
  const { heard } = standIns();
  heard("/work");
  await latest().ends(1);
  await latest().ends(1);
  const { settled } = heard("/work");
  await latest().ends(1);
  expect(processes).toHaveLength(4);
  expect(settled).not.toHaveBeenCalled();
  await latest().ends(1);
  expect(processes).toHaveLength(4);
  expect(settled).toHaveBeenCalledOnce();
});

test("an end while nothing is followed doesn't count against the next process", async () => {
  const { heard } = standIns();
  heard("/before").stop();
  await latest().ends(1);
  expect(processes).toHaveLength(1);
  const { settled } = heard("/work");
  await latest().ends(1);
  expect(processes).toHaveLength(3);
  expect(settled).not.toHaveBeenCalled();
});

test("who hears of one end can stop another folder, which then hears of none", async () => {
  const { follow } = standIns();
  const ended = vi.fn();
  const first = follow("/one", vi.fn(), () => second.stop());
  const second = follow("/two", vi.fn(), ended);
  await latest().ends(1);
  for (const watch of [1, 2]) latest().says({ kind: "started", watch });
  await Promise.all([first.started, second.started]);
  await latest().ends(1);
  expect(ended).not.toHaveBeenCalled();
});

test("a process that doesn't answer for two minutes is ended, and an idle one isn't", async () => {
  const { heard } = standIns();
  heard("/work");
  latest().starts(1);
  await vi.advanceTimersByTimeAsync(60 * MINUTE);
  expect(latest().kill).not.toHaveBeenCalled();

  heard("/stuck");
  await vi.advanceTimersByTimeAsync(MINUTE);
  // Neither another question nor a change is an answer.
  heard("/later");
  latest().says({ kind: "changed", watch: 1, paths: ["a"] });
  await vi.advanceTimersByTimeAsync(MINUTE - 1);
  expect(latest().kill).not.toHaveBeenCalled();
  const [stuck] = processes;
  await vi.advanceTimersByTimeAsync(1);
  expect(stuck?.kill).toHaveBeenCalledExactlyOnceWith("SIGKILL");
  expect(processes).toHaveLength(2);
  expect(latest().asked).toHaveLength(3);
});

test("each answer gives the process two more minutes for the next", async () => {
  const { heard } = standIns();
  heard("/one");
  heard("/two");
  await vi.advanceTimersByTimeAsync(2 * MINUTE - 1);
  latest().starts(1);
  await vi.advanceTimersByTimeAsync(2 * MINUTE - 1);
  expect(latest().kill).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(processes[0]?.kill).toHaveBeenCalledOnce();
});

test("a process that is slow with each of many folders isn't ended", async () => {
  const { heard } = standIns();
  const all = [heard("/one"), heard("/two"), heard("/three")];
  for (const _ of all) {
    await vi.advanceTimersByTimeAsync(0.45 * 2 * MINUTE);
    latest().handles(1);
  }
  for (const watch of [1, 2, 3]) latest().says({ kind: "started", watch });
  await vi.advanceTimersByTimeAsync(2 * MINUTE);
  expect(latest().kill).not.toHaveBeenCalled();
  for (const { settled } of all) {
    expect(settled).toHaveBeenCalledExactlyOnceWith("started");
  }
});

test("a new process that starts only some of its watches is given up", async () => {
  const { heard } = standIns();
  const all = [heard("/one"), heard("/stuck")];
  await latest().ends(1);
  latest().handles(2);
  latest().says({ kind: "started", watch: 1 });
  await vi.advanceTimersByTimeAsync(2 * MINUTE);
  expect(processes).toHaveLength(2);
  expect(all[0]?.ended).toHaveBeenCalledOnce();
  expect(all[1]?.settled).toHaveBeenCalledOnce();
});

test("a process that has handled everything still has to start each watch", async () => {
  const { heard } = standIns();
  const { settled } = heard("/work");
  for (const count of [1, 2]) {
    latest().handles(1);
    await vi.advanceTimersByTimeAsync(2 * MINUTE - 1);
    expect(latest().kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(processes[count - 1]?.kill).toHaveBeenCalledOnce();
  }
  // To handle a command is no answer, or it would be started for ever.
  expect(processes).toHaveLength(2);
  expect(settled).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining("since it didn't answer for 120 s."),
  );
});

test("a start that crosses a stop doesn't handle the stop", async () => {
  const { heard } = standIns();
  heard("/work").stop();
  latest().says({ kind: "started", watch: 1 });
  await vi.advanceTimersByTimeAsync(2 * MINUTE);
  expect(latest().kill).toHaveBeenCalledOnce();
});

test("a process that is stuck in the second of two stops is ended", async () => {
  const { heard } = standIns();
  const all = [heard("/one"), heard("/two")];
  latest().starts(1, 2);
  for (const { stop } of all) stop();
  latest().handles(1);
  await vi.advanceTimersByTimeAsync(2 * MINUTE);
  expect(latest().kill).toHaveBeenCalledOnce();
});

test("a watch stopped before it started needs no start", async () => {
  const { heard } = standIns();
  heard("/work").stop();
  latest().handles(2);
  await vi.advanceTimersByTimeAsync(2 * MINUTE);
  expect(latest().kill).not.toHaveBeenCalled();
});

test("a process that never answers is given up the second time, however long it took", async () => {
  const { heard } = standIns();
  const { calls, settled } = heard("/work");
  await vi.advanceTimersByTimeAsync(2 * MINUTE);
  expect(processes).toHaveLength(2);
  // What an ended process still says counts no more.
  processes[0]?.says({ kind: "started", watch: 1 });
  await processes[0]?.ends(null, "SIGKILL");
  expect(settled).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(2 * MINUTE);
  expect(processes).toHaveLength(2);
  expect(settled).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining("since it didn't answer for 120 s."),
  );
  expect(calls).toEqual([]);
});

test("a process that sends what doesn't fit is ended and started again", async () => {
  const { follow } = standIns();
  const broken = fc
    .oneof(
      fc.jsonValue(),
      fc.record({
        kind: fc.constantFrom("started", "changed", "ended"),
        watch: fc.jsonValue(),
        paths: fc.jsonValue(),
      }),
    )
    .filter((message) => !told.safeParse(message).success);
  await fc.assert(
    fc.asyncProperty(broken, async (message) => {
      const { stop } = follow("/work", vi.fn(), vi.fn());
      const process = latest();
      const count = processes.length;
      process.emit("message", message);
      await soon();
      expect(process.kill).toHaveBeenCalledExactlyOnceWith("SIGKILL");
      expect(processes).toHaveLength(count + 1);
      stop();
      latest().handles(2);
      await vi.advanceTimersByTimeAsync(MINUTE);
    }),
  );
});

test("a process that can't be started is tried twice, and says why", async () => {
  const { heard } = standIns();
  const without = Object.assign(new StandInProcess(), { connected: false });
  vi.mocked(fork).mockReturnValueOnce(without as never);
  vi.mocked(fork).mockImplementationOnce(() => {
    throw systemError("ENOMEM");
  });
  const { settled } = heard("/work");
  without.emit("error", systemError("EMFILE"));
  await soon();
  expect(without.asked).toEqual([]);
  expect(fork).toHaveBeenCalledTimes(2);
  expect(settled).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining("ENOMEM: injected"),
  );
  await vi.advanceTimersByTimeAsync(10 * MINUTE);
  expect(fork).toHaveBeenCalledTimes(2);
});

test("everything can be reported as changed without the process", () => {
  const { heard, reportAllAsChanged } = standIns();
  reportAllAsChanged();
  expect(processes).toEqual([]);
  const [one, two] = [heard("/one"), heard("/two")];
  two.stop();
  reportAllAsChanged();
  expect(one.calls).toEqual([[""]]);
  expect(two.calls).toEqual([]);
});

test("an idle process that is stuck is found once everything is reported as changed", async () => {
  const { heard, reportAllAsChanged } = standIns();
  const { calls } = heard("/work");
  latest().starts(1);
  reportAllAsChanged();
  expect(latest().asked.at(-1)).toEqual({ kind: "check" });
  latest().handles(1);
  await vi.advanceTimersByTimeAsync(60 * MINUTE);
  expect(processes).toHaveLength(1);

  reportAllAsChanged();
  await vi.advanceTimersByTimeAsync(MINUTE);
  reportAllAsChanged();
  await vi.advanceTimersByTimeAsync(MINUTE - 1);
  expect(processes).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(processes[0]?.kill).toHaveBeenCalledExactlyOnceWith("SIGKILL");
  expect(processes).toHaveLength(2);
  calls.length = 0;
  latest().starts(1);
  expect(calls).toEqual([[""]]);
});

test.each([
  [MINUTE - 1, 2],
  [MINUTE, 3],
  [MINUTE + 1, 3],
])(
  "a new process that is stuck when asked after %s ms makes %s processes in all",
  async (ms, count) => {
    const { ended, reportAllAsChanged } = await withSecondProcess();
    latest().starts(1);
    await vi.advanceTimersByTimeAsync(ms);
    reportAllAsChanged();
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    expect(processes).toHaveLength(count);
    expect(ended).toHaveBeenCalledTimes(count === 2 ? 1 : 0);
  },
);

test("the time a new process takes to start its watches isn't time it worked", async () => {
  const { ended } = await withSecondProcess();
  await vi.advanceTimersByTimeAsync(MINUTE);
  latest().starts(1);
  await vi.advanceTimersByTimeAsync(MINUTE - 1);
  await latest().ends(1);
  expect(processes).toHaveLength(2);
  expect(ended).toHaveBeenCalledOnce();
});

test("a sign in between doesn't make the time a new process worked shorter", async () => {
  const { reportAllAsChanged } = await withSecondProcess();
  latest().starts(1);
  await vi.advanceTimersByTimeAsync(MINUTE);
  reportAllAsChanged();
  latest().handles(1);
  await latest().ends(1);
  expect(processes).toHaveLength(3);
});

test("a process that starts no watch is ended however often a window gets the focus", async () => {
  const { heard, reportAllAsChanged } = standIns();
  heard("/work");
  const [stuck] = processes;
  let handled = 0;
  for (let focus = 0; focus < 3; focus += 1) {
    const asked = stuck?.asked.length ?? 0;
    stuck?.handles(asked - handled);
    handled = asked;
    await vi.advanceTimersByTimeAsync(0.7 * MINUTE);
    reportAllAsChanged();
  }
  expect(stuck?.kill).toHaveBeenCalledExactlyOnceWith("SIGKILL");
});

test("an app that ends kills the process and starts none", async () => {
  // Another end soon would give the folder up.
  const { heard, ended, stop, endFollowing, reportAllAsChanged } =
    await withSecondProcess();
  latest().starts(1);
  endFollowing();
  reportAllAsChanged();
  const killed = latest();
  expect(killed.asked).toHaveLength(1);
  expect(killed.kill).toHaveBeenCalledExactlyOnceWith("SIGKILL");
  await killed.ends(null, "SIGKILL");
  stop();
  heard("/later");
  expect(processes).toHaveLength(2);
  expect(ended).not.toHaveBeenCalled();
});

test("an app that followed nothing starts no process to end", () => {
  standIns().endFollowing();
  expect(processes).toEqual([]);
});

/** Follows with real processes, none of which outlives the test. */
function realProcesses(settings: ConstructorParameters<typeof Following>[0]) {
  const app = new Following(settings);
  onTestFinished(() => {
    app.endFollowing();
    // One that the app forgot to kill would keep the test run from ending.
    for (const child of children()) child.kill("SIGKILL");
  });
  return app;
}

const children = (): ChildProcess[] =>
  vi.mocked(fork).mock.results.map(({ value }) => value);

test("the process gets nothing of the app's environment", async () => {
  vi.stubEnv("MENTAL_TEST_SECRET", "secret");
  onTestFinished(() => void vi.unstubAllEnvs());
  const app = realProcesses({
    script: await watchProgram(`process.on("message", ({ watch }) => {
      process.send({ kind: "started", watch });
      const paths = [...Object.keys(process.env), ...process.execArgv];
      process.send({ kind: "changed", watch, paths });
    });`),
  });
  const { calls } = hearing(app.follow)("/work");
  await vi.waitFor(() => expect(calls).toHaveLength(1), SYSTEM_WAIT);
  // macOS gives this one to every program.
  const own = calls.flat().filter((name) => name !== "__CF_USER_TEXT_ENCODING");
  expect(own).toEqual([]);
});

test("a process that keeps its thread to itself is ended", async () => {
  const app = realProcesses({
    script: await watchProgram(`process.on("message", () => { for (;;); });`),
    answerLimitMs: 2_000,
  });
  await expect(
    app.follow("/work", vi.fn(), vi.fn()).started,
  ).rejects.toMatchObject({
    category: "unavailable",
    message: expect.stringContaining("since it didn't answer for 2 s."),
  });
  for (const child of children()) {
    await vi.waitFor(
      () => expect(child.signalCode).toBe("SIGKILL"),
      SYSTEM_WAIT,
    );
  }
});

test("the real process says when it is done with each of many slow folders", async () => {
  const fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
  const app = realProcesses({
    script: await programWatchingWith(`(path, options, ...rest) => {
      const thread = new Int32Array(new SharedArrayBuffer(4));
      // On Linux, Node watches each folder inside on its own.
      if (options?.recursive) Atomics.wait(thread, 0, 0, 1_800);
      return watch(path, options, ...rest);
    }`),
    answerLimitMs: 4_000,
  });
  const folders = [fixture.shared, fixture.svcLive, fixture.svcCopy];
  await Promise.all(
    folders.map((path) => app.follow(path, vi.fn(), vi.fn()).started),
  );
  expect(fork).toHaveBeenCalledOnce();
});

test("messages to a process that has just died harm nothing", async () => {
  const app = realProcesses({
    script: await watchProgram(`process.on("message", ({ watch }) => {
      process.send({ kind: "started", watch });
    });`),
  });
  await app.follow("/first", vi.fn(), vi.fn()).started;
  const [child] = children();
  child?.kill("SIGKILL");
  // The app can't hear of the end while this test keeps its thread.
  const state = () =>
    spawnSync("ps", ["-o", "stat=", "-p", String(child?.pid)], {
      encoding: "utf8",
      timeout: 10_000,
    }).stdout.trim();
  while (child?.exitCode === null && !/^Z|^$/.test(state()));
  expect(child?.connected).toBe(true);
  const later = ["/second", "/third"].map(
    (path) => app.follow(path, vi.fn(), vi.fn()).started,
  );
  await Promise.all(later);
  expect(fork).toHaveBeenCalledTimes(2);
});

test("what the process writes as an error is in the app's own errors", async () => {
  const script = await watchProgram(`process.on("message", () => {
    process.stderr.write("why it failed", () => process.exit(1));
  });`);
  const module = join(import.meta.dirname, "../desktop/files/follow.ts");
  const app = `import { Following } from ${JSON.stringify(module)};
    const app = new Following({ script: ${JSON.stringify(script)} });
    await app.follow("/work", () => {}, () => {}).started.catch(() => {});`;
  const args = ["--input-type=module", "--eval", app];
  const { stderr } = await promisify(execFile)(process.execPath, args, {
    timeout: SYSTEM_WAIT.timeout,
  });
  expect(stderr).toContain("why it failed");
});
