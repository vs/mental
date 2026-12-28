import * as fc from "fast-check";
import { expect, onTestFinished, test, vi } from "vitest";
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
/** A file name holds neither NUL nor a slash. */
const nameBytes = bytes.map((all) =>
  all.filter((byte) => byte !== 0 && byte !== 0x2f),
);

test("any name comes back from the string that stands for it", async () => {
  await fc.assert(
    fc.property(nameBytes, (name) => {
      expect(bytesOfName(nameFrom(name))).toEqual(name);
    }),
  );
});

const isUtf8 = (bytes: Uint8Array) => {
  const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
  return Buffer.from(text).equals(bytes);
};

test.each([
  "00 7f 80",
  "bf c0 80",
  "c1 bf c2 80",
  "df bf c2 7f c2 c0",
  "e0 9f bf e0 a0 80",
  "ed 9f bf ed a0 80",
  "ed bf bf ee 80 80",
  "ef bf bf ef bf",
  "f0 8f bf bf f0 90 80 80",
  "f4 8f bf bf f4 90 80 80",
  "f5 80 80 80 f8 80 80 80 80 ff",
])("a character is kept, and each byte of none: %s", (hex) => {
  const all = Buffer.from(hex.replaceAll(" ", ""), "hex");
  let expected = "";
  for (let at = 0; at < all.length; ) {
    const size = [1, 2, 3, 4].find((each) =>
      isUtf8(all.subarray(at, at + each)),
    );
    const byte = String.fromCharCode(0xdc00 + (all[at] as number));
    expected += size ? all.toString("utf8", at, at + size) : byte;
    at += size ?? 1;
  }
  expect(nameFrom(all)).toBe(expected);
});

test("any text beside a byte that isn't UTF-8 is itself", async () => {
  await fc.assert(
    fc.property(fc.string({ unit: "binary" }), (text) => {
      const all = Buffer.concat([Buffer.from(text), Buffer.from([0xff])]);
      expect(nameFrom(all)).toBe(`${text}\udcff`);
    }),
  );
});

test.each([0, 8_190, 8_191, 8_192, 16_383])(
  "a long name is whole: %i characters before its last byte",
  (count) => {
    const all = Buffer.concat([Buffer.alloc(count, "a"), Buffer.from([0xe9])]);
    expect(nameFrom(all)).toBe(`${"a".repeat(count)}\udce9`);
  },
);

test("a name can be longer than the most arguments a call takes", () => {
  const isWhole =
    nameFrom(Buffer.alloc(200_000, 0xe9)) === "\udce9".repeat(200_000);
  expect(isWhole).toBe(true);
});

test("many bytes that aren't UTF-8 cost no more than one failed reading", () => {
  const decode = vi.spyOn(TextDecoder.prototype, "decode");
  onTestFinished(() => decode.mockRestore());
  expect(nameFrom(Buffer.alloc(20_000, 0xe9))).toBe("\udce9".repeat(20_000));
  expect(decode.mock.calls.length).toBeLessThanOrEqual(1);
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
