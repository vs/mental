import * as fc from "fast-check";
import { expect, test } from "vitest";
import { cargoMessage } from "../desktop/libraries/cargo-message.ts";

test.each([
  ["Cargo's words", "error: no key\n\nCaused by:\n  no\n", undefined],
  ["Windows' line ends", "error: no\r\n  |\r\n", "error: no\n  |"],
  ["a line written over", "10%\r20%", "10%\n20%"],
  ["Unicode's line ends", "one\u2028two\u2029three", "one\ntwo\nthree"],
  ["tabs", "1 |\tkey", "1 | key"],
  ["control characters", "a\u0000b\u0008c\u007fd\u0085", "abcd"],
  ["text that runs the other way", "a\u202eb\u200bc\ufeff", "abc"],
  ["a user and password", "at https://me:pw@a.dev/x", "at https://***@a.dev/x"],
  ["a token", "`git+ssh://token@a.dev`", "`git+ssh://***@a.dev`"],
  ["a password with an @", "https://me:p@w@a.dev", "https://***@a.dev"],
  ["one that breaks its URL", "https://me:p/w?#@a.dev", "https://***@a.dev"],
  ["one with a URL in it", "https://me:p://w@a.dev", "https://***@a.dev"],
  ["a hidden one", "https:/\u200b/me:pw@a.dev", "https://***@a.dev"],
  ["two of them", "a://b:c@d,e://f:g@h", "a://***@h"],
  ["a package's version", "https://a.dev/i#one@1.0.0", undefined],
  ["an address", "git@a.dev:me/x", undefined],
])("%s: what is shown of it", (_name, stderr, shown = stderr.trim()) => {
  expect(cargoMessage(stderr)).toBe(shown);
});

test.each(["", " \n\t", "\u0000"])("%j says nothing", (stderr) => {
  expect(cargoMessage(stderr)).toBeNull();
});

const linesOf = (count: number) => Array(count).fill("a").join("\n");

test.each([
  ["19 lines", linesOf(19), linesOf(19)],
  ["20 lines", linesOf(20), linesOf(20)],
  ["21 lines", linesOf(21), `${linesOf(20)}…`],
  ["1,999 characters", "a".repeat(1_999), "a".repeat(1_999)],
  ["2,000 characters", "a".repeat(2_000), "a".repeat(2_000)],
  ["2,001 characters", "a".repeat(2_001), `${"a".repeat(1_999)}…`],
  [
    "a character of two halves at the cut",
    `${"a".repeat(1_998)}😀b`,
    `${"a".repeat(1_998)}…`,
  ],
  [
    "a password across the cut",
    `${"a".repeat(1_980)} https://me:${"p".repeat(50)}@a.dev`,
    `${"a".repeat(1_980)} https://***@a.dev`,
  ],
])("%s: a longer message is cut, and says so", (_name, stderr, shown) => {
  expect(cargoMessage(stderr)).toBe(shown);
});

test("whatever Cargo writes is shown as short, plain text", async () => {
  const noise = fc.oneof(
    fc.string({ unit: "binary" }),
    fc.constantFrom("\n", "\r", "\t", "\u001b[31m", "\u202e", "@", "://", ":"),
    fc.string({ minLength: 500, maxLength: 1_500 }),
  );
  const secret = fc
    .tuple(fc.webUrl(), fc.stringMatching(/^[!-~]*$/))
    .map(([url, rest]) => url.replace("://", `://me:PASSWORD${rest}@`));
  await fc.assert(
    fc.property(
      fc.array(fc.oneof(noise, secret), { maxLength: 40 }),
      (parts) => {
        const shown = cargoMessage(parts.join("")) ?? "";
        expect(shown.length).toBeLessThanOrEqual(2_000);
        expect(shown.split("\n").length).toBeLessThanOrEqual(20);
        expect(shown).not.toMatch(/[^\P{Cc}\n]|\p{Cf}|\p{Zl}|\p{Zp}/u);
        expect(shown).not.toContain("PASSWORD");
      },
    ),
  );
});
