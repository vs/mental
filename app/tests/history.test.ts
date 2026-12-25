import * as fc from "fast-check";
import { expect, test } from "vitest";
import {
  back,
  forward,
  type History,
  keepSpots,
  leave,
  noHistory,
  type Spot,
  update,
  visit,
} from "../ui/state/history.ts";

const spot = (path: string, line = 0, scrollTop = 0): Spot => ({
  place: { repository: "one", path, line, column: 0 },
  scrollTop,
});
const [a, b, c, d] = ["a.py", "b.py", "c.py", "d.py"].map((path) =>
  spot(path),
) as [Spot, Spot, Spot, Spot];

/** The history after jumps from each spot to the next. */
const jumps = (first: Spot, ...others: Spot[]): History =>
  others.reduce(
    ({ history, from }, to) => ({
      history: visit(history, from, to),
      from: to,
    }),
    { history: noHistory, from: first },
  ).history;

const current = ({ spots, at }: History) => spots[at];

test("back and forward go through the places of the jumps", () => {
  const start = jumps(a, b, c);
  expect(current(start)).toBe(c);
  expect(current(back(start))).toBe(b);
  expect(current(back(back(start)))).toBe(a);
  expect(current(forward(back(back(start))))).toBe(b);
});

test("back at the start and forward at the end change nothing", () => {
  const end = jumps(a, b);
  expect(forward(end)).toEqual(end);
  const start = back(end);
  expect(back(start)).toEqual(start);
  expect(back(noHistory)).toEqual(noHistory);
  expect(forward(noHistory)).toEqual(noHistory);
});

test("a jump forgets what was forward", () => {
  const { spots, at } = visit(back(back(jumps(a, b, c))), a, d);
  expect(spots).toEqual([a, d]);
  expect(at).toBe(1);
});

test.each([
  ["repository", { repository: "two" }],
  ["path", { path: "other.py" }],
  ["line", { line: 1 }],
  ["column", { column: 1 }],
])(
  "a jump to the same place adds nothing, unless its %s differs",
  (_, other) => {
    const history = jumps(a, b);
    expect(visit(history, { ...b, scrollTop: 40 }, b)).toBe(history);
    const to = { ...b, place: { ...b.place, ...other } };
    expect(visit(history, b, to).spots).toEqual([a, b, to]);
  },
);

test("a jump from nowhere adds only where it goes", () => {
  expect(visit(noHistory, undefined, a).spots).toEqual([a]);
  expect(visit(jumps(a, b), undefined, c).spots).toEqual([a, b, c]);
});

test("a place is kept as it was left", () => {
  const left = spot("b.py", 70, 900);
  expect(leave(jumps(a, b), left).spots).toEqual([a, left]);
  expect(visit(jumps(a, b), left, c).spots).toEqual([a, left, c]);
});

test("a file opened without a jump is left between the places around it", () => {
  const history = back(jumps(a, b, c));
  const strayed = leave(history, d);
  expect(strayed.spots).toEqual([a, b, d, c]);
  expect(current(strayed)).toBe(d);
  expect(current(back(strayed))).toBe(b);
  expect(current(forward(strayed))).toBe(c);
  expect(visit(history, d, a).spots).toEqual([a, b, d, a]);
});

test("a place is kept as it is left without back or forward", () => {
  const history = back(jumps(a, b, c));
  const left = spot("b.py", 70, 900);
  expect(update(history, left)).toEqual({ spots: [a, left, c], at: 1 });
});

test.each([
  ["another file", jumps(a, b), c],
  ["the file of an older place", jumps(a, b), spot("a.py", 9)],
  ["nothing", jumps(a, b), undefined],
  ["a file before any jump", noHistory, a],
])("leaving %s changes no place", (_, history, left) => {
  expect(update(history, left)).toBe(history);
});

test("nothing is left while nothing is shown", () => {
  const history = jumps(a, b);
  expect(leave(history, undefined)).toBe(history);
});

test.each([
  [199, 199, 0],
  [200, 200, 0],
  [201, 200, 1],
])("of %i places, the last %i are kept", (count, kept, first) => {
  const all = Array.from({ length: count }, (_, line) => spot("a.py", line));
  const { spots, at } = jumps(...(all as [Spot, ...Spot[]]));
  expect(spots).toHaveLength(kept);
  expect(spots[0]).toBe(all[first]);
  expect(at).toBe(kept - 1);
});

test("a place left between 200 others drops the oldest", () => {
  const all = Array.from({ length: 200 }, (_, line) => spot("a.py", line));
  const strayed = leave(back(jumps(...(all as [Spot, ...Spot[]]))), b);
  expect(strayed.spots).toHaveLength(200);
  expect(strayed.spots[0]).toBe(all[1]);
  expect(current(strayed)).toBe(b);
  expect(current(forward(strayed))).toBe(all[199]);
});

test("places that aren't kept are passed over", () => {
  const history = back(jumps(a, b, c));
  const without = (...paths: string[]) =>
    keepSpots(history, ({ path }) => !paths.includes(path));
  expect(without()).toEqual(history);
  expect(current(without("a.py"))).toBe(b);
  expect(current(without("b.py"))).toBe(a);
  expect(without("a.py", "b.py")).toEqual({ spots: [c], at: 0 });
  expect(without("a.py", "b.py", "c.py")).toEqual(noHistory);
});

const anySpot = fc
  .record({ path: fc.constantFrom("a", "b", "c"), line: fc.nat(2) })
  .map(({ path, line }) => spot(path, line));
type Step = (history: History) => History;
const anyStep: fc.Arbitrary<Step> = fc.oneof(
  fc.constantFrom<Step>(back, forward),
  fc.tuple(fc.option(anySpot, { nil: undefined }), anySpot).map(
    ([from, to]): Step =>
      (history) =>
        visit(history, from, to),
  ),
  anySpot.map(
    (now): Step =>
      (history) =>
        leave(history, now),
  ),
  fc.option(anySpot, { nil: undefined }).map(
    (now): Step =>
      (history) =>
        update(history, now),
  ),
  fc.constantFrom("a", "b").map(
    (gone): Step =>
      (history) =>
        keepSpots(history, ({ path }) => path !== gone),
  ),
);

test("whatever is done, the user is at one of the last 200 places", async () => {
  await fc.assert(
    fc.property(fc.array(anyStep, { maxLength: 700, size: "max" }), (steps) => {
      let history = noHistory;
      for (const step of steps) {
        history = step(history);
        const { spots, at } = history;
        expect(spots.length).toBeLessThanOrEqual(200);
        expect(at).toBeGreaterThanOrEqual(0);
        expect(at).toBeLessThan(Math.max(spots.length, 1));
        if (at > 0) expect(forward(back(history))).toEqual(history);
        if (at < spots.length - 1) {
          expect(back(forward(history))).toEqual(history);
        }
      }
    }),
    { numRuns: 60 },
  );
});

test("after any jump the user is where it went, and nothing is forward", async () => {
  await fc.assert(
    fc.property(fc.array(anyStep), anySpot, anySpot, (steps, from, to) => {
      const before = steps.reduce((held, step) => step(held), noHistory);
      const after = visit(before, from, to);
      if (after === before) {
        expect(from.place).toEqual(to.place);
        return;
      }
      expect(current(after)).toBe(to);
      expect(current(back(after))).toBe(from);
      expect(after.at).toBe(after.spots.length - 1);
    }),
  );
});
