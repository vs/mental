import * as fc from "fast-check";
import { expect, test } from "vitest";
import { bytesOfName, nameFrom, shownName } from "../host/raw-name.ts";

const latin1 = (text: string) => Buffer.from(text, "latin1");

test.each([
  ["bad-\xe9.py", "bad-\udce9.py", "bad-\\xE9.py"],
  ["\x7f\x80\xff", "\x7f\udc80\udcff", "\x7f\\x80\\xFF"],
  ["an unfinished \xe2\x82", "an unfinished \udce2\udc82", "\\xE2\\x82"],
  ["a longer / \xc0\xaf", "a longer / \udcc0\udcaf", "\\xC0\\xAF"],
  ["a surrogate \xed\xb3\xa9", "\udced\udcb3\udca9", "\\xED\\xB3\\xA9"],
  ["past the last \xf4\x90\x80\x80", "\udcf4\udc90\udc80\udc80", "\\xF4"],
])("bytes that aren't UTF-8 are kept: %j", (bytes, name, shown) => {
  expect(nameFrom(latin1(bytes))).toContain(name);
  expect(shownName(nameFrom(latin1(bytes)))).toContain(shown);
});

test.each([
  "a.py",
  "\ufeffété 😀 \ufffd.py",
  "back\\slash \\n \\x41 \\xe9 \\xE \\xG9 \\\\",
])("a name in UTF-8 is itself, and shown as it is: %j", (name) => {
  expect(nameFrom(Buffer.from(name))).toBe(name);
  expect(shownName(name)).toBe(name);
});

test.each([
  ["\\xE9", "\\\\xE9"],
  ["\\\\x80", "\\\\\\\\x80"],
  ["\\\udce9", "\\\\\\xE9"],
])(
  "a backslash that would look like an escape is doubled: %j",
  (name, shown) => {
    expect(shownName(name)).toBe(shown);
  },
);

const pieces = ["\\", "x", "E9", "80", "\xe9", "\x80", "\xc3\xa9", "\xf0", "a"];
const bytes = fc.oneof(
  fc.uint8Array({ maxLength: 12 }),
  fc
    .array(fc.constantFrom(...pieces), { maxLength: 8 })
    .map((parts) => new Uint8Array(latin1(parts.join("")))),
);
const nameBytes = bytes.map((all) => all.filter((byte) => byte % 47 !== 0));

test("any name comes back from the string that stands for it", async () => {
  await fc.assert(
    fc.property(nameBytes, (name) => {
      expect(bytesOfName(nameFrom(name))).toEqual(name);
    }),
  );
});

test("two names never show the same text", async () => {
  await fc.assert(
    fc.property(nameBytes, nameBytes, (one, other) => {
      fc.pre(!Buffer.from(one).equals(other));
      expect(shownName(nameFrom(one))).not.toBe(shownName(nameFrom(other)));
    }),
    { numRuns: 1_000 },
  );
});

/** Undoes `shownName`, which proves that no two names share a text. */
function hiddenIn(shown: string): string {
  return shown.replace(
    /(\\+)(?:x([89A-F][0-9A-F]))/g,
    (_, slashes: string, hex: string) => {
      const kept = "\\".repeat(Math.floor(slashes.length / 2));
      const isEscape = slashes.length % 2 === 1;
      const byte = String.fromCharCode(0xdc00 + Number.parseInt(hex, 16));
      return kept + (isEscape ? byte : `x${hex}`);
    },
  );
}

test("the text shown tells the name", async () => {
  await fc.assert(
    fc.property(nameBytes, (bytes) => {
      const name = nameFrom(bytes);
      expect(hiddenIn(shownName(name))).toBe(name);
    }),
    { numRuns: 1_000 },
  );
});

test("a path is shown as its parts are", async () => {
  await fc.assert(
    fc.property(fc.array(nameBytes, { minLength: 1 }), (parts) => {
      const names = parts.map(nameFrom);
      expect(shownName(names.join("/"))).toBe(names.map(shownName).join("/"));
    }),
  );
});
