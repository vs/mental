/**
 * A path's bytes needn't be UTF-8. Inside the app such a path is a string too,
 * in which a lone surrogate from U+DC80 to U+DCFF stands for each byte that
 * isn't: valid UTF-8 never gives one.
 */
export function nameFrom(bytes: Uint8Array): string {
  const whole = decoded(bytes);
  if (whole !== undefined) return whole;
  let name = "";
  for (let at = 0; at < bytes.length; ) {
    const size = sizeOfPiece(bytes, at);
    const piece = decoded(bytes.subarray(at, at + size));
    name += piece ?? String.fromCharCode(0xdc00 + (bytes[at] as number));
    at += piece === undefined ? 1 : size;
  }
  return name;
}

const strict = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function decoded(bytes: Uint8Array): string | undefined {
  try {
    return strict.decode(bytes);
  } catch {
    return undefined;
  }
}

/** Of all the ASCII from there on, or of the one other character there. */
function sizeOfPiece(bytes: Uint8Array, at: number): number {
  const first = bytes[at] as number;
  if (first < 0x80) {
    const end = bytes.subarray(at).findIndex((byte) => byte >= 0x80);
    return end === -1 ? bytes.length - at : end;
  }
  if (first < 0xc0) return 1;
  if (first < 0xe0) return 2;
  return first < 0xf0 ? 3 : 4;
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
 * A path as the page shows it, never the same for two: `\xE9` is a byte that
 * isn't UTF-8, and backslashes before one, or before text that looks like one,
 * are doubled.
 */
export function shownName(name: string): string {
  if (name.isWellFormed() && !name.includes("\\x")) return name;
  return name
    .replace(/\\+(?=x[89A-F][0-9A-F]|[\udc80-\udcff])/gu, "$&$&")
    .replace(/[\udc80-\udcff]/gu, (each) => `\\x${hex(each)}`);
}

const byteOf = (surrogate: string) => surrogate.charCodeAt(0) - 0xdc00;

const hex = (surrogate: string) => byteOf(surrogate).toString(16).toUpperCase();
