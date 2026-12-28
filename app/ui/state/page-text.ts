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

/**
 * The characters that are laid out as one run. Digits, symbols and punctuation
 * that all scripts share are in none: they go with the letters around them.
 */
const LETTERS = [
  "\\p{scx=Latin}\\p{scx=Greek}\\p{scx=Cyrillic}",
  "\\p{scx=Hiragana}\\p{scx=Katakana}",
  ...SCRIPTS.map((script) => `\\p{scx=${script}}`),
];
/** What is of no known script is one character. */
const RUNS = new RegExp(
  [...LETTERS.map((own) => `[${own}]+`), "."].join("|"),
  "gsu",
);
const SHARED = /[\p{scx=Common}\p{scx=Inherited}]+/gu;
/** Besides letters: signs of direction, controls, and emoji, drawn in color. */
const SET_APART =
  /(?![\t\n])[\p{Bidi_C}\p{Cc}]|\p{Emoji_Presentation}|\ufe0f/gu;

const COLOR_EMOJI =
  /(?:\p{RI}{2}|\p{Emoji}\ufe0f|(?!\p{RI})\p{Emoji_Presentation})(?![\ufe0e\u20e0])/gu;
const EMOJI = /\p{Emoji_Presentation}|(?=[\u{1f000}-\u{1ffff}])\p{Emoji}/gu;

/** What makes a text slow to lay out, apart from its length. */
export interface LayoutCost {
  /** Of the script, the direction, or between text and emoji. */
  changes: number;
  /** Beyond ASCII. One that is repeated, as in a drawn line, counts once. */
  symbols: number;
  /** Emoji to draw as text, for which the browser tries all the fonts there are. */
  textEmoji: number;
  /** Characters beyond ASCII, whose lines cost more the longer their block is. */
  foreign: number;
}

export function layoutCost(text: string): LayoutCost {
  const count = (pattern: RegExp, within = text) =>
    within.match(pattern)?.length ?? 0;
  const runs = count(RUNS, text.replace(SHARED, ""));
  return {
    changes: Math.max(runs - 1, 0) + count(SET_APART),
    symbols: count(/(?![\0-\x7f])(\p{S})\1*/gu),
    textEmoji: count(EMOJI, text.replace(COLOR_EMOJI, "")),
    foreign: count(/[^\0-\x7f]/gu),
  };
}
