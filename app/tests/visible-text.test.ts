import * as fc from "fast-check";
import { expect, test } from "vitest";
import { visiblePath, visibleText } from "../host/visible-text.ts";

test.each([
  ["/code/shared", "/code/shared"],
  ["/code/été 😀/ab c", "/code/été 😀/ab c"],
  ["a\nb\tc\u007f", "a\\u{A}b\\u{9}c\\u{7F}"],
  ["moc.\u202Eexe\u2066", "moc.\\u{202E}exe\\u{2066}"],
  ["a\u200Bb\uFEFF\u3164", "a\\u{200B}b\\u{FEFF}\\u{3164}"],
  ["a\u00A0b\u2028", "a\\u{A0}b\\u{2028}"],
  ["bad-\udce9", "bad-\\u{DCE9}"],
  ["\\u{A}", "\\u{5C}u{A}"],
  ["a\u2800b", "a\\u{2800}b"],
  ["a   b ", "a \\u{20}\\u{20}b "],
  [
    "a\u2044b\u2215c\u29F8d\uFF0Fe",
    "a\\u{2044}b\\u{2215}c\\u{29F8}d\\u{FF0F}e",
  ],
])("what can't be seen in %j is written out", (text, shown) => {
  expect(visibleText(text)).toBe(shown);
});

test.each([
  ["/code/ab c", "/code/ab c"],
  ["/code/shared ", "/code/shared\\u{20}"],
  ["/ code /  a", "/\\u{20}code\\u{20}/\\u{20}\\u{20}a"],
  ["/ /\n", "/\\u{20}/\\u{A}"],
])("a space that ends or starts a name in %j is written out", (path, shown) => {
  expect(visiblePath(path)).toBe(shown);
});

const pieces = [
  ..."\\u{A}0/ \n\u202E\u2066\u200F\u200B\u00AD\u{E0041}é\u2800\u2215  //",
  "\udce9",
];
const texts = fc.oneof(
  fc.string({ unit: "binary" }),
  fc.array(fc.constantFrom(...pieces)).map((parts) => parts.join("")),
);
const HIDDEN =
  /[^\P{C} ]|[^\P{Z} ]|\p{Default_Ignorable_Code_Point}|[\u2800\u2044\u2215\u29F8\uFF0F]| {2}/u;

test.each([
  ["text", visibleText, HIDDEN],
  ["path", visiblePath, new RegExp(`${HIDDEN.source}|^ | $|/ | /`, "u")],
])(
  "nothing hidden is left in a %s, and it tells what it stands for",
  async (_, visible, hidden) => {
    await fc.assert(
      fc.property(texts, (text) => {
        const shown = visible(text);
        expect(shown).not.toMatch(hidden);
        const read = shown.replace(/\\u\{([0-9A-F]+)\}/g, (_, hex: string) =>
          String.fromCodePoint(Number.parseInt(hex, 16)),
        );
        expect(read).toBe(text);
      }),
      { numRuns: 1_000 },
    );
  },
);
