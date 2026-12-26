import { realpath, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { setTimeout as pause } from "node:timers/promises";
import { expect, onTestFinished, test, vi } from "vitest";
import { answerWithin } from "../desktop/limit.ts";
import { block } from "./support/block.ts";
import { REAL_SYSTEM_MS } from "./support/limits.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

/** Asks the disk in four steps, and does `between` before each but the first. */
async function fourSteps(between = () => {}): Promise<string> {
  const path = await realpath(tmpdir());
  between();
  await stat(path);
  between();
  await stat(path);
  between();
  await stat(path);
  return "answered";
}

const isSlow = (limit: string) => `Not within ${limit}.`;

/** Asks a disk that never answers, and tells what became of the request. */
function askSilentDisk(limitMs: number) {
  const start = performance.now();
  const aborted = vi.fn();
  const ended = answerWithin(limitMs, isSlow, (signal) => {
    signal.addEventListener("abort", aborted);
    return new Promise<never>(() => {});
  }).catch(({ message }: Error) => ({
    message,
    ms: performance.now() - start,
  }));
  return { aborted, ended };
}

test("an answer has its time once the blocked process goes on", async () => {
  const answer = answerWithin(500, isSlow, () => fourSteps());
  block(750);
  expect(await answer).toBe("answered");
});

test("an answer has its time each time the process was blocked", async () => {
  const answer = answerWithin(500, isSlow, () => fourSteps(() => block(250)));
  expect(await answer).toBe("answered");
});

test("a silent disk has its limit and the time blocked", async () => {
  const { aborted, ended } = askSilentDisk(300);
  block(500);
  const { message, ms } = await ended;
  expect(message).toBe("Not within 0.3 s.");
  expect(ms).toBeGreaterThanOrEqual(690);
  expect(aborted).toHaveBeenCalledOnce();
});

test("time blocked long before the limit doesn't count either", async () => {
  const { aborted, ended } = askSilentDisk(500);
  await pause(150);
  block(300);
  const { ms } = await ended;
  expect(ms).toBeGreaterThanOrEqual(740);
  expect(aborted).toHaveBeenCalledOnce();
});

/** A clock and timers that the test moves, each by itself. */
function clockByHand() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const clock = vi.spyOn(performance, "now").mockReturnValue(0);
  onTestFinished(() => {
    vi.useRealTimers();
    clock.mockRestore();
  });
  return clock;
}

test.each([99, 100, 101, 250])("a limit of %i ms ends then", async (limit) => {
  clockByHand();
  const { aborted, ended } = askSilentDisk(limit);
  await vi.advanceTimersByTimeAsync(limit - 1);
  expect(aborted).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(aborted).toHaveBeenCalledOnce();
  await ended;
});

/**
 * Tells how many timers a limit of 2 s takes, whose nth comes as late as
 * `latenessOf` says.
 */
async function timersOf(latenessOf: (n: number) => number): Promise<number> {
  const clock = clockByHand();
  const { aborted } = askSilentDisk(2_000);
  let now = 0;
  let timers = 0;
  while (aborted.mock.calls.length === 0 && timers < 50) {
    timers += 1;
    now += 100 + latenessOf(timers);
    clock.mockReturnValue(now);
    await vi.advanceTimersByTimeAsync(100);
  }
  return timers;
}

test.each([
  { late: "none", latenessOf: () => 0, timers: 20 },
  { late: "each", latenessOf: () => 110, timers: 21 },
  {
    late: "all but the last",
    latenessOf: (n: number) => (n < 20 ? 110 : 0),
    timers: 20,
  },
  {
    late: "the last, by 99 ms",
    latenessOf: (n: number) => (n === 20 ? 99 : 0),
    timers: 20,
  },
  {
    late: "the last, by 100 ms",
    latenessOf: (n: number) => (n === 20 ? 100 : 0),
    timers: 21,
  },
])(
  "a limit of 20 timers with $late late takes $timers",
  async ({ latenessOf, timers }) => {
    expect(await timersOf(latenessOf)).toBe(timers);
  },
);

test("a short last step that comes late is granted a whole one", async () => {
  const clock = clockByHand();
  const { aborted } = askSilentDisk(1);
  clock.mockReturnValue(500);
  await vi.advanceTimersByTimeAsync(1);
  await vi.advanceTimersByTimeAsync(99);
  expect(aborted).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(aborted).toHaveBeenCalledOnce();
});
