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

/** The history after one step from where it is, with that place as it was. */
const wentBack = (history: History) => back(history, current(history));
const wentForward = (history: History) => forward(history, current(history));
const historyAt = (spots: Spot[], position: number): History => ({
  spots,
  at: position,
});

test("back and forward go through the places the user came to", () => {
  const start = jumps(a, b, c);
  expect(current(start)).toBe(c);
  expect(wentBack(start)).toEqual(historyAt([a, b, c], 1));
  expect(wentBack(historyAt([a, b, c], 1))).toEqual(historyAt([a, b, c], 0));
  expect(wentForward(historyAt([a, b, c], 0))).toEqual(historyAt([a, b, c], 1));
});

test("there is no way back at the start, nor forward at the end", () => {
  expect(wentForward(jumps(a, b))).toBeUndefined();
  expect(wentBack(historyAt([a, b], 0))).toBeUndefined();
  for (const now of [undefined, a]) {
    expect(back(noHistory, now)).toBeUndefined();
    expect(forward(noHistory, now)).toBeUndefined();
  }
});

test("with no file shown, back leads to the one left last", () => {
  expect(back(jumps(a, b), undefined)).toEqual(historyAt([a, b], 1));
  expect(forward(jumps(a, b), undefined)).toBeUndefined();
  expect(back(historyAt([a, b], 0), undefined)).toEqual(historyAt([a, b], 0));
  expect(forward(historyAt([a, b], 0), undefined)).toEqual(
    historyAt([a, b], 1),
  );
});

test("back and forward keep the place they leave as it is left", () => {
  const left = spot("b.py", 70, 900);
  expect(back(historyAt([a, b, c], 1), left)).toEqual(
    historyAt([a, left, c], 0),
  );
  expect(forward(historyAt([a, b, c], 1), left)).toEqual(
    historyAt([a, left, c], 2),
  );
});

test("the page and the source of one place are two steps", () => {
  const page: Spot = { ...a, view: "page" };
  expect(jumps(page, a)).toEqual(historyAt([page, a], 1));
  expect(jumps(b, a, { ...a, view: "source" }).spots).toEqual([b, a]);
  const cut = jumps(page, b, a);
  const kept = ({ path }: Spot["place"]) => path === "a.py";
  expect(keepSpots(cut, a, kept)).toEqual(historyAt([page, a], 1));
  expect(leave(historyAt([b, a], 0), page).spots).toEqual([b, page, a]);
});

test("a page scrolled to another line is another step for who jumps back there", () => {
  const top: Spot = { place: a.place, view: "page" };
  const below: Spot = { ...top, topLine: 40 };
  expect(jumps(below, top).spots).toEqual([below, top]);
  expect(jumps(top, below).spots).toEqual([top, below]);
  expect(jumps({ ...top, topLine: 0 }, top)).toEqual(noHistory);
  expect(jumps(below, { ...below })).toEqual(noHistory);
  expect(jumps({ ...a, topLine: 40 }, a)).toEqual(noHistory);
});

test("a file that was only shown is between the places around it", () => {
  expect(back(historyAt([a, b, c], 1), d)).toEqual(historyAt([a, b, d, c], 1));
  expect(forward(historyAt([a, b, c], 1), d)).toEqual(
    historyAt([a, b, d, c], 3),
  );
});

test("a file shown at the place of the next step is that step", () => {
  const left = { ...c, scrollTop: 900 };
  expect(leave(historyAt([a, b, c], 1), left)).toEqual(
    historyAt([a, b, left], 2),
  );
  expect(back(historyAt([a, b, c], 1), left)).toEqual(
    historyAt([a, b, left], 1),
  );
  expect(forward(historyAt([a, b, c], 1), left)).toBeUndefined();
});

test("a file shown at another place than the next step leaves that step", () => {
  const left = spot("c.py", 70, 900);
  expect(leave(historyAt([a, b, c], 1), left)).toEqual(
    historyAt([a, b, left, c], 2),
  );
  expect(forward(historyAt([a, b, c], 1), left)).toEqual(
    historyAt([a, b, left, c], 3),
  );
});

test("files visited in turn are a step each time", () => {
  expect(jumps(a, b, a, b)).toEqual(historyAt([a, b, a, b], 3));
});

test("a jump forgets what was forward", () => {
  expect(visit(historyAt([a, b, c], 0), a, d)).toEqual(historyAt([a, d], 1));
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

test("coming again from nowhere to the place left last adds nothing", () => {
  const history = historyAt([a, b], 0);
  expect(visit(history, undefined, { ...a, scrollTop: 40 })).toBe(history);
  const further = spot("a.py", 9);
  expect(visit(history, undefined, further).spots).toEqual([a, further]);
});

test("a place is kept as it was left", () => {
  const left = spot("b.py", 70, 900);
  expect(leave(jumps(a, b), left).spots).toEqual([a, left]);
  expect(visit(jumps(a, b), left, c).spots).toEqual([a, left, c]);
});

test("a file that was only shown is kept once it is left", () => {
  const history = historyAt([a, b, c], 1);
  expect(leave(history, d)).toEqual(historyAt([a, b, d, c], 2));
  expect(leave(noHistory, d)).toEqual(historyAt([d], 0));
  expect(visit(history, d, a).spots).toEqual([a, b, d, a]);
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
  const history = jumps(...(all as [Spot, ...Spot[]]));
  expect(history).toEqual(historyAt(all.slice(first), kept - 1));
});

test.each([
  [198, 199, 0],
  [199, 200, 0],
  [200, 200, 1],
])(
  "a file left between %i others makes %i places, and %i are dropped",
  (count, kept, first) => {
    const all = Array.from({ length: count }, (_, line) => spot("a.py", line));
    const left = leave(historyAt(all, count - 2), b);
    expect(left).toEqual(
      historyAt([...all.slice(first, -1), b, ...all.slice(-1)], kept - 2),
    );
  },
);

test("places that aren't kept are passed over", () => {
  const history = historyAt([a, b, c], 1);
  const without = (...paths: string[]) =>
    keepSpots(history, undefined, ({ path }) => !paths.includes(path));
  expect(without()).toBe(history);
  expect(without("a.py")).toEqual(historyAt([b, c], 0));
  expect(without("b.py")).toEqual(historyAt([a, c], 0));
  expect(without("a.py", "b.py", "c.py")).toEqual(noHistory);
});

test("what was forward stays so when all before it is dropped", () => {
  const history = keepSpots(
    historyAt([a, b, c], 1),
    undefined,
    ({ path }) => path === "c.py",
  );
  expect(back(history, undefined)).toBeUndefined();
  expect(forward(history, undefined)).toEqual(historyAt([c], 0));
  expect(back(history, d)).toBeUndefined();
  expect(forward(history, d)).toEqual(historyAt([d, c], 1));
});

const read = (path: string, text: string, line = 0): Spot => ({
  ...spot(path, line),
  content: { text },
});

test("a file read again shares its text with the step before", () => {
  const first = read("a.py", "same");
  const again = read("a.py", "same", 9);
  const left = leave(historyAt([first, b, a], 2), again);
  expect(left).toEqual(historyAt([first, b, again], 2));
  expect(current(left)?.content).toBe(first.content);
  const between = leave(historyAt([first, b], 1), again);
  expect(current(between)?.content).toBe(first.content);
});

test.each([
  ["another text", read("a.py", "one"), read("a.py", "two")],
  ["another file", read("b.py", "same"), read("a.py", "same")],
  ["no text", a, read("a.py", "same")],
])("a step shares nothing with %s", (_, other, now) => {
  const left = leave(historyAt([other, c], 1), now);
  expect(current(left)).toBe(now);
  expect(left.spots[0]).toBe(other);
});

test("a step without a text gets none", () => {
  const left = leave(historyAt([read("a.py", "same"), b], 1), a);
  expect(current(left)?.content).toBeUndefined();
});

const withoutB = (history: History, now?: Spot) =>
  keepSpots(history, now, ({ path }) => path !== "b.py");

test.each([
  [0, 0],
  [1, 0],
  [2, 0],
  [4, 0],
  [5, 1],
  [6, 2],
])(
  "equal places around those left out become one, from step %i",
  (position, reached) => {
    const history = historyAt([a, b, a, b, a, c, a], position);
    expect(withoutB(history)).toEqual(historyAt([a, c, a], reached));
  },
);

test("places left out keep the others of a file, and where the user is now", () => {
  const further = spot("a.py", 50);
  expect(withoutB(historyAt([a, b, further], 2))).toEqual(
    historyAt([a, further], 1),
  );
  expect(withoutB(historyAt([a, b, a], 2), further)).toEqual(
    historyAt([a, further], 1),
  );
  expect(withoutB(historyAt([a, b, further], 2), a)).toEqual(historyAt([a], 0));
});

test("equal places stay while none is left out", () => {
  const history = historyAt([a, a, c], 1);
  expect(withoutB(history, a)).toBe(history);
});

const anySpot = fc
  .record({ path: fc.constantFrom("a", "b", "c"), line: fc.nat(2) })
  .map(({ path, line }) => spot(path, line));
const anyNow = fc.option(anySpot, { nil: undefined });
type Step = (history: History) => History;
const anyStep: fc.Arbitrary<Step> = fc.oneof(
  fc.tuple(fc.constantFrom(back, forward), anyNow).map(
    ([go, now]): Step =>
      (history) =>
        go(history, now) ?? history,
  ),
  fc.tuple(anyNow, anySpot).map(
    ([from, to]): Step =>
      (history) =>
        visit(history, from, to),
  ),
  anyNow.map(
    (now): Step =>
      (history) =>
        leave(history, now),
  ),
  fc.constantFrom("a", "b").map(
    (gone): Step =>
      (history) =>
        keepSpots(history, undefined, ({ path }) => path !== gone),
  ),
);
const anyHistory = fc
  .array(anyStep, { maxLength: 700, size: "max" })
  .map((steps) => steps.reduce((held, step) => step(held), noHistory));

test("whatever is done, at most 200 places are kept, and the user is at one", async () => {
  await fc.assert(
    fc.property(anyHistory, anySpot, (history, now) => {
      expect(history.spots.length).toBeLessThanOrEqual(200);
      expect(history.at).toBeGreaterThanOrEqual(-1);
      expect(history.at).toBeLessThan(history.spots.length);
      const left = leave(history, now);
      expect(left.spots.length).toBeLessThanOrEqual(200);
      expect(current(left)).toBe(now);
    }),
    { numRuns: 60 },
  );
});

test("leaving out places leaves no equal ones side by side", async () => {
  await fc.assert(
    fc.property(anyHistory, anySpot, (history, now) => {
      const kept = keepSpots(history, now, ({ path }) => path !== "a");
      if (kept === history) return;
      expect(kept.at).toBeGreaterThanOrEqual(-1);
      expect(kept.at).toBeLessThan(kept.spots.length);
      for (const [index, { place }] of kept.spots.entries()) {
        expect(place.path).not.toBe("a");
        expect(place).not.toEqual(kept.spots[index + 1]?.place);
      }
      if (now.place.path !== "a") {
        expect(current(kept)?.place).toEqual(now.place);
      }
    }),
    { numRuns: 60 },
  );
});

test("back and then forward is where the user was, and the other way", async () => {
  await fc.assert(
    fc.property(anyHistory, anySpot, (history, now) => {
      const left = leave(history, now);
      for (const [go, comeBack] of [
        [wentBack, wentForward],
        [wentForward, wentBack],
      ] as const) {
        const gone = go(left);
        if (gone) expect(comeBack(gone)).toEqual(left);
      }
    }),
    { numRuns: 60 },
  );
});

test("after any jump the user is where it went, and nothing is forward", async () => {
  await fc.assert(
    fc.property(anyHistory, anySpot, anySpot, (before, from, to) => {
      const after = visit(before, from, to);
      if (after === before) {
        expect(from.place).toEqual(to.place);
        return;
      }
      expect(current(after)).toBe(to);
      expect(current(wentBack(after) as History)).toBe(from);
      expect(wentForward(after)).toBeUndefined();
    }),
    { numRuns: 60 },
  );
});
