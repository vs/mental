import * as fc from "fast-check";
import { expect, test } from "vitest";
import { isTooRepeated, MOST_COPIES } from "../../ui/repeated.ts";

/** One stands in an earlier one or in the drawing, and copies others by their place. */
interface Group {
  around: number;
  copies: number[];
}

const MOST_GROUPS = 7;

const groups = (isForward: boolean) =>
  fc
    .array(
      fc.record({
        around: fc.nat(MOST_GROUPS),
        copies: fc.array(fc.nat(MOST_GROUPS), { maxLength: 6 }),
      }),
      { minLength: 1, maxLength: MOST_GROUPS },
    )
    .map((all) =>
      all.map(
        ({ around, copies }, at): Group => ({
          around: isForward ? -1 : (around % (at + 1)) - 1,
          copies: isForward
            ? copies.map((step) => at + 1 + (step % 2))
            : copies,
        }),
      ),
    );

// Following an endless one to the limit takes long, so few of them do.
const drawings = fc.oneof(
  { weight: 4, arbitrary: groups(true) },
  { weight: 1, arbitrary: groups(false) },
);

/** Each group copies the next one, so that the copies multiply. */
const chains = fc
  .array(fc.integer({ min: 2, max: 4 }), { minLength: 7, maxLength: 7 })
  .map((counts) =>
    counts.map(
      (count, at): Group => ({
        around: -1,
        copies: Array.from({ length: count }, () => at + 1),
      }),
    ),
  );

/** One more group copies what is missing, first the largest that still fits. */
function filledTo(total: number, chain: Group[]): Group[] {
  const copies: number[] = [];
  const all = [...chain, { around: -1, copies: [] }];
  const filled = [...all, { around: -1, copies }];
  for (const at of all.keys()) {
    copies.push(at);
    while (countCopies(filled) <= total) copies.push(at);
    copies.pop();
  }
  return filled;
}

function drawn(all: Group[]): Uint8Array {
  const inside = (parent: number): string =>
    all
      .map(({ around, copies }, at) =>
        around === parent
          ? `<g id="g${at}">${copies.map((to) => `<use href="#g${to}"/>`).join("")}${inside(at)}</g>`
          : "",
      )
      .join("");
  return new TextEncoder().encode(
    `<svg xmlns="http://www.w3.org/2000/svg">${inside(-1)}</svg>`,
  );
}

/** Endless where a group comes to copy itself. */
function countCopies(all: Group[]): number {
  const known = new Map<number, number>();
  const sizeOf = (at: number, above: number[]): number => {
    const group = all[at];
    if (!group) return 0;
    if (above.includes(at)) return Number.POSITIVE_INFINITY;
    const inside = [...above, at];
    const size =
      known.get(at) ??
      1 +
        copiedBy(group, inside) +
        group.copies.length +
        sum(
          all.map((each, to) => (each.around === at ? sizeOf(to, inside) : 0)),
        );
    known.set(at, size);
    return size;
  };
  const copiedBy = ({ copies }: Group, above: number[]) =>
    sum(copies.map((to) => sizeOf(to, above)));
  return sum(all.map((group) => copiedBy(group, [])));
}

const sum = (parts: number[]) => parts.reduce((all, part) => all + part, 0);

test("the copies of a drawing are counted, whatever stands in or copies what", async () => {
  await fc.assert(
    fc.property(drawings, (all) => {
      expect(isTooRepeated(drawn(all))).toBe(countCopies(all) > MOST_COPIES);
    }),
    { numRuns: 40 },
  );
});

test("a drawing may have as many copies as the limit, and not one more", async () => {
  await fc.assert(
    fc.property(chains, (chain) => {
      for (const [total, isOver] of [
        [MOST_COPIES, false],
        [MOST_COPIES + 1, true],
      ] as const) {
        const all = filledTo(total, chain);
        expect(countCopies(all)).toBe(total);
        expect(isTooRepeated(drawn(all))).toBe(isOver);
      }
    }),
    { numRuns: 4 },
  );
});

test("no bytes keep an image from an answer", async () => {
  const parts = [
    '<svg xmlns="http://www.w3.org/2000/svg">',
    "</svg>",
    '<g id="a">',
    "</g>",
    '<use href="',
    "#a",
    "%",
    '"/>',
  ];
  const pieces = fc.array(fc.oneof(fc.constantFrom(...parts), fc.string()));
  const bytes = fc.oneof(
    fc.uint8Array(),
    pieces.map((given) => new TextEncoder().encode(given.join(""))),
  );
  await fc.assert(
    fc.property(bytes, (given) => {
      expect(isTooRepeated(given)).toBeTypeOf("boolean");
    }),
  );
});
