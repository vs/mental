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
