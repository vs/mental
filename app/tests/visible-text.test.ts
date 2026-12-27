import * as fc from "fast-check";
import { expect, test } from "vitest";
import { visibleText } from "../host/visible-text.ts";

test.each([
  ["/code/shared", "/code/shared"],
  ["/code/été 😀/ab c", "/code/été 😀/ab c"],
  ["a\nb\tc\u007f", "a\\u{A}b\\u{9}c\\u{7F}"],
  ["moc.\u202Eexe\u2066", "moc.\\u{202E}exe\\u{2066}"],
  ["a\u200Bb\uFEFF\u3164", "a\\u{200B}b\\u{FEFF}\\u{3164}"],
  ["a\u00A0b\u2028", "a\\u{A0}b\\u{2028}"],
  ["bad-\udce9", "bad-\\u{DCE9}"],
  ["\\u{A}", "\\u{5C}u{A}"],
])("what can't be seen in %j is written out", (text, shown) => {
  expect(visibleText(text)).toBe(shown);
});

const pieces = [
  ..."\\u{A}0/ \n\u202E\u2066\u200F\u200B\u00AD\u{E0041}é",
  "\udce9",
];
const texts = fc.oneof(
  fc.string({ unit: "binary" }),
  fc.array(fc.constantFrom(...pieces)).map((parts) => parts.join("")),
);
const HIDDEN = /[^\P{C} ]|[^\P{Z} ]|\p{Default_Ignorable_Code_Point}/u;

test("nothing hidden is left, and the text tells what it stands for", async () => {
  await fc.assert(
    fc.property(texts, (text) => {
      const shown = visibleText(text);
      expect(shown).not.toMatch(HIDDEN);
      const read = shown.replace(/\\u\{([0-9A-F]+)\}/g, (_, hex: string) =>
        String.fromCodePoint(Number.parseInt(hex, 16)),
      );
      expect(read).toBe(text);
    }),
    { numRuns: 1_000 },
  );
});
