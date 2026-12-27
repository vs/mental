const HIDDEN = /[\\\p{C}\p{Default_Ignorable_Code_Point}]|[^\P{Z} ]/gu;

/**
 * Text from outside the app, such as a path that the user decides on, with
 * nothing in it that they can't see: a control character, a mark that changes
 * the direction or a space but the usual one is its code, `\u{202E}`. So is a
 * backslash, and no other text looks like a code.
 */
export const visibleText = (text: string) =>
  text.replace(HIDDEN, (each) => `\\u{${hex(each)}}`);

const hex = (character: string) =>
  (character.codePointAt(0) as number).toString(16).toUpperCase();
