import { expect, test } from "vitest";
import { oneAtATime } from "../ui/state/one-at-a-time.ts";

function work() {
  const started: PromiseWithResolvers<void>[] = [];
  const run = () => {
    const step = Promise.withResolvers<void>();
    started.push(step);
    return step.promise;
  };
  return { started, run };
}
const turn = () => new Promise((resolve) => setTimeout(resolve));

test("only the newest work asked for meanwhile is done after", async () => {
  const { started, run } = work();
  const inTurn = oneAtATime();
  const done: string[] = [];
  const named = (name: string) => () => {
    done.push(name);
    return run();
  };
  const all = inTurn("a", named("first"));
  inTurn("a", named("second"));
  inTurn("a", named("third"));
  expect(done).toEqual(["first"]);
  started[0]?.resolve();
  await turn();
  expect(done).toEqual(["first", "third"]);
  started[1]?.resolve();
  await all;
  inTurn("a", named("fourth"));
  expect(done).toEqual(["first", "third", "fourth"]);
});

test("work under another key doesn't wait", () => {
  const { started, run } = work();
  const inTurn = oneAtATime();
  inTurn("a", run);
  inTurn("b", run);
  expect(started).toHaveLength(2);
});
