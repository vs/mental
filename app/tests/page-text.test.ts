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
  ["Hebrew", "שלום עולם", 0],
  ["Hebrew after a word", "a שלום", 1],
  ["Hebrew between words", "a שלום b", 2],
  ["Japanese, by its two kinds of letters", "これは日本語です。", 2],
  ["Hindi with its marks", "नमस्ते दुनिया।", 0],
  [
    "Chinese with its punctuation",
    "说明：「先」，再；吗？“好”…１～３、￥５",
    0,
  ],
  ["Korean with digits and full stops", "버전 3.12 이상. (필수)", 0],
  ["half-width letters", "ｶﾞｰ「カー」", 0],
  ["symbols, after any letters", "a ∀→ か →√✓ か", 1],
  ["emoji, one by one", "a 😀😀 b", 2],
  ["a symbol that is drawn as an emoji", "⚠ ⚠️", 1],
  ["letters of a rare script, one by one", "ᚠᚢᚦ", 2],
  ["control characters, beside each character", "a\u0001b\u0085c\n\td", 2],
  ["signs of direction, beside each character", "a\u{202e}b\u{2066}c", 2],
])("counts the changes in %s", (_, text, expected) => {
  expect(layoutCost(text).changes).toBe(expected);
});

test.each<[string, string, number]>([
  ["none", "a+b=$2 — “你好，：１” ①", 0],
  ["those of any kind", "a ∀ → ✓ € 😀 か", 5],
  ["a drawn line", "├────┤ ── ==", 4],
])("counts symbols: %s", (_, text, expected) => {
  expect(layoutCost(text).symbols).toBe(expected);
});

test.each<[string, string, number]>([
  ["none", "😀 🗑️ 🇫🇷🇩🇪 👨‍👩‍👧 👍🏽 1️⃣ ⚠ ⚠\ufe0e ✔ 7", 0],
  ["pictures without the sign for color", "🗑 🛠", 2],
  ["emoji with the sign for text", "😀\ufe0e ✅\ufe0e", 2],
  ["emoji that are crossed out", "😀\u20e0", 1],
  ["half a flag", "🇫🇷🇩", 1],
])("counts emoji to draw as text: %s", (_, text, expected) => {
  expect(layoutCost(text).textEmoji).toBe(expected);
});

test.each<[string, string, number]>([
  ["none", "all of ASCII ~\n", 0],
  ["those beyond ASCII", "é а — 你", 4],
])("counts foreign characters: %s", (_, text, expected) => {
  expect(layoutCost(text).foreign).toBe(expected);
});
