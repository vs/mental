/**
 * A path's bytes needn't be UTF-8. Inside the app such a path is a string too,
 * in which a lone surrogate from U+DC80 to U+DCFF stands for each byte that
 * isn't: valid UTF-8 never gives one.
 */
export function nameFrom(bytes: Uint8Array): string {
  const whole = decoded(bytes);
  if (whole !== undefined) return whole;
  let name = "";
  let characters: number[] = [];
  for (let at = 0; at < bytes.length; ) {
    const character = characterAt(bytes, at);
    characters.push(character ?? 0xdc00 + (bytes[at] as number));
    at += character === undefined ? 1 : sizeOf(character);
    if (characters.length === MOST_AT_ONCE) {
      name += String.fromCodePoint(...characters);
      characters = [];
    }
  }
  return name + String.fromCodePoint(...characters);
}

/** A call takes no more arguments than fit on the stack. */
const MOST_AT_ONCE = 8_192;

const strict = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function decoded(bytes: Uint8Array): string | undefined {
  try {
    return strict.decode(bytes);
  } catch {
    return undefined;
  }
}

/** `undefined` for bytes that are no character: an error for each is slow. */
function characterAt(bytes: Uint8Array, at: number): number | undefined {
  const first = bytes[at] as number;
  if (first < 0x80) return first;
  if (first < 0xc0 || first > 0xf7) return undefined;
  const size = first < 0xe0 ? 2 : first < 0xf0 ? 3 : 4;
  let character = first & (0x7f >> size);
  for (const next of bytes.subarray(at + 1, at + size)) {
    if (next >> 6 !== 0b10) return undefined;
    character = (character << 6) | (next & 0x3f);
  }
  const isWhole = at + size <= bytes.length;
  const isSurrogate = character >= 0xd800 && character <= 0xdfff;
  const isCharacter = character <= 0x10ffff && !isSurrogate;
  return isWhole && isCharacter && sizeOf(character) === size
    ? character
    : undefined;
}

/** How many bytes UTF-8 has for a character: it refuses one written in more. */
function sizeOf(character: number): number {
  if (character < 0x80) return 1;
  if (character < 0x800) return 2;
  return character < 0x10000 ? 3 : 4;
}

/** The bytes that `nameFrom` made the name from. */
export function bytesOfName(name: string): Uint8Array {
  const encoder = new TextEncoder();
  const bytes = Array.from(name, (character) =>
    character.isWellFormed()
      ? [...encoder.encode(character)]
      : [byteOf(character)],
  );
  return Uint8Array.from(bytes.flat());
}

/**
 * A path as the page shows it, in which no escape looks like another file's
 * name: `\xE9` is a byte that isn't UTF-8, and backslashes before one, or before
 * text that looks like one, are doubled.
 */
export function shownName(name: string): string {
  if (name.isWellFormed() && !name.includes("\\x")) return name;
  return name
    .replace(/\\+(?=x[89A-F][0-9A-F]|[\udc80-\udcff])/gu, "$&$&")
    .replace(/[\udc80-\udcff]/gu, (each) => `\\x${hex(each)}`);
}

const byteOf = (surrogate: string) => surrogate.charCodeAt(0) - 0xdc00;

const hex = (surrogate: string) => byteOf(surrogate).toString(16).toUpperCase();
