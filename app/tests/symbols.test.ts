import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import {
  findByNamePath,
  isInText,
  namePath,
} from "../desktop/navigation/symbols.ts";
import type { DocumentSymbol } from "../desktop/servers/messages.ts";

const symbol = (
  name: string,
  line: number,
  children?: DocumentSymbol[],
): DocumentSymbol => ({
  name,
  selectionRange: {
    start: { line, character: 4 },
    end: { line, character: 4 + name.length },
  },
  ...(children && { children }),
});

const tree = [
  symbol("Client", 0, [
    symbol("fetch", 1, [symbol("retry", 2)]),
    symbol("fetch", 5),
  ]),
  symbol("fetch", 9),
  symbol("Client", 12, [symbol("close", 13)]),
];

test.each([
  [0, 4, ["Client"]],
  [1, 6, ["Client", "fetch"]],
  [2, 9, ["Client", "fetch", "retry"]],
  [5, 4, ["Client", "fetch"]],
  [9, 4, ["fetch"]],
  [13, 4, ["Client", "close"]],
])(
  "the symbol at %i:%i has its names from the outside in",
  (line, character, path) => {
    expect(namePath(tree, { line, character })).toEqual(path);
  },
);

describe("the name of `Client` is", () => {
  test.each([
    [3, null],
    [4, ["Client"]],
    [10, ["Client"]],
    [11, null],
  ])("at column %i: %j", (character, path) => {
    expect(namePath(tree, { line: 0, character })).toEqual(path);
  });

  test("on no other line", () => {
    expect(namePath(tree, { line: 3, character: 6 })).toBeNull();
  });
});

test.each([
  [["Client", "fetch"], 1],
  [["fetch"], 9],
  // The second class of the name has it, as with a conditional definition.
  [["Client", "close"], 13],
])("the first symbol with the names %j is found", (path, line) => {
  expect(findByNamePath(tree, path)).toEqual({ line, character: 4 });
});

test.each([
  [["retry"]],
  [["Client", "missing"]],
  [["fetch", "retry"]],
  [["client"]],
])("no symbol has the names %j", (path) => {
  expect(findByNamePath(tree, path)).toBeNull();
});

/** Trees with names that repeat, each symbol on a line of its own. */
const trees = fc
  .letrec<{ shape: Shape[] }>((tie) => ({
    shape: fc.array(
      fc.record({
        name: fc.constantFrom("a", "b", "c"),
        below: fc.oneof(
          { maxDepth: 3 },
          fc.constant<Shape[]>([]),
          tie("shape"),
        ),
      }),
      { maxLength: 4 },
    ),
  }))
  .shape.map((shapes) => {
    let line = 0;
    const place = ({ name, below }: Shape): DocumentSymbol =>
      symbol(name, line++, below.map(place));
    return shapes.map(place);
  });

interface Shape {
  name: string;
  below: Shape[];
}

/** Every symbol with its names, in the order of the text. */
const flat = (
  symbols: DocumentSymbol[],
  above: string[] = [],
): { path: string[]; at: DocumentSymbol["selectionRange"]["start"] }[] =>
  symbols.flatMap(({ name, selectionRange, children = [] }) => [
    { path: [...above, name], at: selectionRange.start },
    ...flat(children, [...above, name]),
  ]);

test("the names at a symbol find the first symbol with the same names", () => {
  fc.assert(
    fc.property(trees, (symbols) => {
      const all = flat(symbols);
      for (const { path, at } of all) {
        expect(namePath(symbols, at)).toEqual(path);
        const first = all.find((each) => `${each.path}` === `${path}`);
        expect(findByNamePath(symbols, path)).toEqual(first?.at);
      }
    }),
  );
});

test.each([
  [0, 0, true],
  [0, 3, true],
  [0, 4, false],
  [1, 0, true],
  [2, 2, true],
  [3, 1, true],
  [3, 2, false],
  [4, 0, false],
])("a text of four lines has %i:%i: %s", (line, character, isThere) => {
  expect(isInText("one\r\n\rab\nc", { line, character })).toBe(isThere);
});
