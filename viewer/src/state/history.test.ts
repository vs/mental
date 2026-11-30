import { expect, test } from "vitest";
import { emptyHistory, goBack, goForward, visit } from "./history.js";

test("f11_history_back_and_forward", () => {
  let history = visit(emptyHistory, "a");
  history = visit(history, "b");
  const back = goBack(history, "c");
  expect(back?.focus).toBe("b");
  const again = back && goBack(back.history, back.focus);
  expect(again?.focus).toBe("a");
  const forward = again && goForward(again.history, again.focus);
  expect(forward?.focus).toBe("b");
  const last = forward && goForward(forward.history, forward.focus);
  expect(last?.focus).toBe("c");
  expect(last && goForward(last.history, last.focus)).toBeNull();
});

test("there is no way back at the start, and a visit drops the way forward", () => {
  expect(goBack(emptyHistory, "a")).toBeNull();
  const back = goBack(visit(emptyHistory, "a"), "b");
  expect(back && goForward(visit(back.history, back.focus), "c")).toBeNull();
});

test("a visit to where the focus already is adds no step", () => {
  expect(visit(visit(emptyHistory, "a"), "a").back).toEqual(["a"]);
});
