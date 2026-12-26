import { realpath, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { setTimeout as pause } from "node:timers/promises";
import { expect, onTestFinished, test, vi } from "vitest";
import { answerWithin } from "../desktop/limit.ts";
import { block } from "./support/block.ts";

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
  const answer = answerWithin(1_000, isSlow, () => fourSteps());
  block(1_500);
  expect(await answer).toBe("answered");
});

test("an answer has its time each time the process was blocked", async () => {
  const answer = answerWithin(1_000, isSlow, () => fourSteps(() => block(600)));
  expect(await answer).toBe("answered");
});

test("a silent disk has its limit and the time blocked", async () => {
  const { aborted, ended } = askSilentDisk(300);
  block(900);
  const { message, ms } = await ended;
  expect(message).toBe("Not within 0.3 s.");
  expect(ms).toBeGreaterThanOrEqual(1_190);
  expect(aborted).toHaveBeenCalledOnce();
});

test("time blocked long before the limit doesn't count either", async () => {
  const { aborted, ended } = askSilentDisk(1_000);
  await pause(150);
  block(600);
  const { ms } = await ended;
  expect(ms).toBeGreaterThanOrEqual(1_490);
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

test.each([
  { late: 99, counts: 1 },
  { late: 100, counts: 0 },
  { late: 101, counts: 0 },
])("a timer $late ms late counts $counts times", async ({ late, counts }) => {
  const clock = clockByHand();
  const { aborted, ended } = askSilentDisk(100);
  clock.mockReturnValue(100 + late);
  await vi.advanceTimersByTimeAsync(100);
  expect(aborted).toHaveBeenCalledTimes(counts);
  await vi.advanceTimersByTimeAsync(100);
  expect(aborted).toHaveBeenCalledOnce();
  await ended;
});
