import * as fc from "fast-check";
import { expect, test } from "vitest";
import { brokenUp, layoutCost, MOST_UNBROKEN } from "../ui/state/page-text.ts";

const long = "x".repeat(MOST_UNBROKEN);

test.each<[string, string, (string | string[])[] | "whole"]>([
  ["no text", "", []],
  ["a word of the length", long, [long]],
  ["a word one longer", `${long}x`, [[long, "x"]]],
  ["a word of twice the length", long + long, [[long, long]]],
  ["a longer one", `${long + long}x`, [[long, long, "x"]]],
  ["words apart", `${long} ${long}\t${long}\n${long}`, "whole"],
  ["a long word between others", `a ${long}b c`, ["a ", [long, "b"], " c"]],
  ["one without a space to break at", `${long}\u{a0}b`, [[long, "\u{a0}b"]]],
  ["as many flags as fit", "🇫🇷".repeat(25), "whole"],
  ["one flag more", "🇫🇷".repeat(26), [["🇫🇷".repeat(25), "🇫🇷"]]],
  ["Chinese, which breaks anywhere", "你".repeat(300), "whole"],
  ["Japanese, which breaks anywhere", "のカ".repeat(150), "whole"],
  ["a long word after Chinese", `你${long}b`, ["你", [long, "b"]]],
])("breaks up %s", (_, text, expected) => {
  expect(brokenUp(text)).toEqual(expected === "whole" ? [text] : expected);
});

const LETTERS = [
  "a",
  "7",
  "é",
  "e\u{301}",
  "ש",
  "بَّ",
  "क्षि",
  "가",
  "🇫🇷",
  "👨‍👩‍👧‍👦",
  "1️⃣",
  " ",
  "\r",
  "你",
];

test("breaks up any text only between its characters, and says all of it", async () => {
  const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });
  const words = fc
    .array(fc.tuple(fc.constantFrom(...LETTERS), fc.nat(120)), { maxLength: 8 })
    .map((runs) =>
      runs.map(([letter, count]) => letter.repeat(count)).join(""),
    );
  await fc.assert(
    fc.property(words, (text) => {
      const pieces = brokenUp(text).flat();
      expect(pieces.join("")).toBe(text);
      const starts = new Set([0, text.length]);
      for (const { index } of graphemes.segment(text)) starts.add(index);
      let at = 0;
      for (const piece of pieces) {
        expect(starts).toContain(at);
        at += piece.length;
        // The last character of a piece can be of several units.
        const longest = piece.match(/[^ \n你]+/g) ?? [""];
        for (const word of longest) {
          expect(word.length).toBeLessThan(MOST_UNBROKEN + 12);
        }
      }
    }),
    { numRuns: 500 },
  );
});

test.each<[string, string, number]>([
  ["nothing", "", 0],
  ["prose of one script", "Plain words, 12 of them.", 0],
  ["scripts that share a font", "word слово λόγος — “é”", 0],
  ["a table drawn with lines", "┌──┐\n│ a│", 0],
  ["Hebrew", "שלום עולם", 0],
  ["Hebrew after a word", "a שלום", 1],
  ["Hebrew between words", "a שלום b", 2],
  ["Japanese, by its two kinds of letters", "これは日本語です。", 2],
  ["Hindi with its marks", "नमस्ते दुनिया।", 0],
  ["symbols, one by one", "a∀∀∀", 3],
  ["emoji, one by one", "😀😀", 1],
  ["letters of a rare script, one by one", "ᚠᚢᚦ", 2],
  ["control characters, beside each character", "a\u0001b\u0085c\n\td", 2],
  ["signs of direction, beside each character", "a\u{202e}b\u{2066}c", 2],
])("counts the changes in %s", (_, text, expected) => {
  expect(layoutCost(text).changes).toBe(expected);
});

test.each<[string, string, number]>([
  ["none", "word слово 你好 これは नमस्ते שלום — ├─┤", 0],
  ["symbols and emoji", "a ∀ 😀 b", 2],
  ["letters of a rare script", "ᚠᚢ ᚦ", 3],
])("counts characters of no known script: %s", (_, text, expected) => {
  expect(layoutCost(text).rare).toBe(expected);
});

test.each<[string, string, number]>([
  ["none", "all of ASCII ~\n", 0],
  ["those beyond ASCII", "é а — 你", 4],
])("counts foreign characters: %s", (_, text, expected) => {
  expect(layoutCost(text).foreign).toBe(expected);
});
