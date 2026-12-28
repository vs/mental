import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import {
  findByNamePath,
  findDeclared,
  hasNameAtStart,
  isInFunction,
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
  kind: 5,
  range: {
    start: { line, character: 0 },
    end: { line: line + 2, character: 0 },
  },
  selectionRange: {
    start: { line, character: 4 },
    end: { line, character: 4 + name.length },
  },
  ...(children && { children }),
});

const over = (from: number, to: number) => ({
  start: { line: from, character: 0 },
  end: { line: to, character: 0 },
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
  ["Client", [0, 0], 0, null],
  ["Client", [2, 0], 0, null],
  ["fetch", [1, 0], 1, "Client"],
  ["retry", [3, 0], 2, "fetch"],
  ["fetch", [5, 4], 5, null],
  ["fetch", [9, 0], 9, null],
  ["close", [14, 0], 13, "Client"],
] as const)(
  "%s around %j is named on line %i, in %s",
  (name, at, named, container) => {
    const [line, character] = at;
    const nested = [
      { ...symbol("Client", 0, tree[0]?.children), range: over(0, 4) },
      symbol("fetch", 5),
      ...tree.slice(1),
    ];
    expect(findDeclared(nested, name, { line, character })).toEqual({
      position: { line: named, character: 4 },
      container,
    });
  },
);

test.each([
  ["Client", 30],
  ["close", 0],
])("%s isn't declared around line %i", (name, line) => {
  expect(findDeclared(tree, name, { line, character: 0 })).toBeNull();
});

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

test("the names at a symbol find the first symbol with the same names", async () => {
  await fc.assert(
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

describe("a position in a function", () => {
  const at = (line: number, character: number) => ({ line, character });
  const typed = (
    kind: number,
    [first, last]: [number, number],
    children?: DocumentSymbol[],
  ): DocumentSymbol => ({
    ...symbol("name", first, children),
    kind,
    range: { start: at(first, 0), end: at(last, 9) },
  });
  const inClass = (kind: number) => [
    typed(5, [0, 9], [typed(kind, [2, 6], [typed(5, [4, 5])])]),
  ];

  test.each([
    ["a method's parameter", 6, at(2, 12), true],
    ["a constructor's parameter", 9, at(2, 12), true],
    ["a function's variable", 12, at(3, 0), true],
    ["a name that a function declares", 12, at(4, 5), true],
    ["the end of a function", 12, at(6, 9), true],
    ["the function's own name", 12, at(2, 4), false],
    ["beyond the end of a function", 12, at(6, 10), false],
    ["a class's type parameter", 12, at(0, 12), false],
    ["a variable's value", 13, at(3, 0), false],
  ])("can be %s", (_, kind, position, isIn) => {
    expect(isInFunction(inClass(kind), position)).toBe(isIn);
  });
});

test.each([
  [[], false],
  [[[0, 1]], false],
  [[[1, 0]], false],
  [
    [
      [3, 0],
      [0, 0],
    ],
    true,
  ],
])("the names at %j have one at the start: %s", (starts, isAtStart) => {
  const named = starts.map(([line = 0, character = 0]) => {
    const start = { line, character };
    const range = { start, end: { line, character: character + 4 } };
    return { ...symbol("name", line), range, selectionRange: range };
  });
  expect(hasNameAtStart(named)).toBe(isAtStart);
});
