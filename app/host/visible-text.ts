/** Backslashes, what can't be seen, and what looks like a slash. */
const HIDDEN =
  /[\\\u2800\u2044\u2215\u29F8\uFF0F\p{C}\p{Default_Ignorable_Code_Point}]|[^\P{Z} ]|(?<= ) /gu;

/** A space that starts or ends a name in a path. */
const OUTER_SPACE = /(?<![^/]) | (?![^/])/g;

/**
 * Text from outside the app with nothing in it that the user can't see: a
 * control character, a mark that changes the direction, a space after another or
 * one but the usual is its code, `\u{202E}`. So is what looks like a slash, and a
 * backslash, so that no other text looks like a code.
 */
export const visibleText = (text: string) => text.replace(HIDDEN, codeOf);

/** A path that the user decides on, in which each name also shows its ends. */
export const visiblePath = (path: string) =>
  visibleText(path).replace(OUTER_SPACE, codeOf);

const codeOf = (character: string) =>
  `\\u{${(character.codePointAt(0) as number).toString(16).toUpperCase()}}`;
