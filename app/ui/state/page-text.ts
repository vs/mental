/** In characters, of a word that no line can break. */
export const MOST_UNBROKEN = 100;

/**
 * Any that can be too long: an expression counts a pair of UTF-16 units as one.
 * Chinese and Japanese break at any character.
 */
const LONG_WORD = new RegExp(
  `[^ \\t\\n\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}]{${MOST_UNBROKEN / 2},}`,
  "gu",
);

const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });

/**
 * The parts of a text, with the pieces of each word that is too long. The time
 * that the browser takes to wrap a word grows with the square of its length.
 */
export function brokenUp(text: string): (string | string[])[] {
  const parts: (string | string[])[] = [];
  let start = 0;
  for (const { 0: word, index } of text.matchAll(LONG_WORD)) {
    const pieces = piecesOf(word);
    if (pieces.length === 1) continue;
    parts.push(text.slice(start, index), pieces);
    start = index + word.length;
  }
  return [...parts, text.slice(start)].filter((part) => part !== "");
}

function piecesOf(word: string): string[] {
  const pieces: string[] = [];
  let start = 0;
  for (const { index } of graphemes.segment(word)) {
    if (index - start < MOST_UNBROKEN) continue;
    pieces.push(word.slice(start, index));
    start = index;
  }
  return [...pieces, word.slice(start)];
}

const SCRIPTS =
  "Arabic Armenian Bengali Devanagari Ethiopic Georgian Gujarati Gurmukhi Hangul Han Hebrew Kannada Khmer Lao Malayalam Myanmar Oriya Sinhala Tamil Telugu Thai Tibetan".split(
    " ",
  );

/** The characters of one font and direction, as the inside of a class of them. */
const KNOWN = [
  // With the Latin and general punctuation, and the lines of drawn tables.
  "\\p{sc=Latin}\\p{sc=Greek}\\p{sc=Cyrillic}\\p{sc=Inherited}\\0-\\u024f\\u2000-\\u206f\\u2500-\\u259f",
  ...["\\p{scx=Hiragana}\\p{scx=Katakana}"]
    .concat(SCRIPTS.map((script) => `\\p{scx=${script}}`))
    // With the punctuation of East Asia.
    .map((own) => `${own}\\p{sc=Inherited}\\s\\u3000-\\u303f\\uff00-\\uff0f`),
];
const RARE = new RegExp(`[^${KNOWN.join("")}]`, "gu");
/** What is of no known script is one character. */
const RUNS = new RegExp(
  [...KNOWN.map((own) => `[${own}]+`), "."].join("|"),
  "gsu",
);

/** What makes a text slow to lay out, apart from its length. */
export interface LayoutCost {
  /** Of the script or the direction, and control characters. */
  changes: number;
  /** Characters of no known script, each of which can need a font of its own. */
  rare: number;
  /** Characters beyond ASCII, whose lines cost more the longer their block is. */
  foreign: number;
}

export function layoutCost(text: string): LayoutCost {
  const runs = text.match(RUNS)?.length ?? 1;
  return {
    changes:
      runs - 1 + (text.match(/(?![\t\n])[\p{Bidi_C}\p{Cc}]/gu)?.length ?? 0),
    rare: text.match(RARE)?.length ?? 0,
    foreign: text.match(/[^\0-\x7f]/gu)?.length ?? 0,
  };
}
