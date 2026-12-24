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
  ["two addresses", "a://b:c@d and e://f:g@h/x", "a://***@h/x"],
  [
    "a password with a space",
    '"https://me:p w@a.dev/x"',
    '"https://***@a.dev/x"',
  ],
  [
    "one with a no-break space",
    "https://me:p\u00a0/w@a.dev",
    "https://***@a.dev",
  ],
  ["one of digits", "a://b:1@d", "a://***@d"],
  ["one that begins with them", "https://me:1@w@a.dev", "https://***@a.dev"],
  ["one like a port", "https://me.x:80/p@a.dev", "https://***@a.dev"],
  ["one like a port, of no host", "https://me:80/p x", "https://*** x"],
  ["a number too long for a port", "https://a.dev:123456/x", "https://***"],
  [
    "a password without an @",
    "https://me:pw x, a://b:c",
    "https://*** x, a://***",
  ],
  [
    "one before an address",
    "https://me:p@w@1.0 a://b:c",
    "https://***@1.0 a://***",
  ],
  ["a user and a port", "ssh://git@a.dev:22/x.git", "ssh://***@a.dev:22/x.git"],
  ["a port", "at https://a.dev:8443/x, https://b.dev:1", undefined],
  ["a port and a package", "`https://a.dev:8443/x#dep@1.0.0-rc.1`", undefined],
  ["a port and no whole version", "ssh://a.dev:22/x@1.0", "ssh://***@1.0"],
  ["a port and an address", "a://b.c:1/d@10.0.0.1", "a://***@10.0.0.1"],
  ["a port, then a password", "a://b.c:1/x d://e:f@g", "a://***@g"],
  ["a local port", "http://localhost:80: refused", undefined],
  ["words after a colon", "at https://a.dev: not found", undefined],
  [
    "who needs a package",
    "    ... required by package `dep v1.0.0 (ssh://git@a.dev/b.git#0123abcd)`",
    "... required by package `dep v1.0.0 (ssh://***@a.dev/b.git#0123abcd)`",
  ],
  [
    "a package in a folder with an @",
    "... which satisfies path dependency `b` of package `a v0.1.0 (/me@corp/a)`",
    undefined,
  ],
  ["a quoted URL", '6 | a = { git = "https://a.dev/x", b = 1 }', "6 | ***"],
  [
    "a quoted @",
    'at\n114 | a = "b@c"\n    |     ^',
    "at\n114 | ***\n    |     ^",
  ],
  [
    "one of many quoted",
    'at\n 9 | |  "b@c",\n10 | | ]',
    "at\n 9 | ***\n10 | | ]",
  ],
  ["a quote without its start", '6 | ...pwpw", b = 1 }', "6 | ***"],
  ["one without its middle", '6 | a = "me:pw...pw" }', "6 | ***"],
  ["one cut with one character", "6 │ a = …pw", "6 │ ***"],
  [
    "a quote with nothing to hide",
    'at\n  6 | a = { path = "../b" }',
    undefined,
  ],
  ["a bar without a number", "a | ... b@c", undefined],
  ["a package's version", "https://a.dev/i#one@1.0.0", undefined],
  ["an address", "git@a.dev:me/x", undefined],
])("%s: what is shown of it", (_name, stderr, shown = stderr.trim()) => {
  expect(cargoMessage(stderr)).toBe(shown);
});

test.each(["", " \n\t", "\u0000"])("%j says nothing", (stderr) => {
  expect(cargoMessage(stderr)).toBeNull();
});

const warnings = "warning: unused key `error`\n".repeat(30);

test.each([
  ["error: no", `${warnings}error: no\nerror: more`, "error: no\nerror: more"],
  ["error[E1]: no", `${warnings}\r\nerror[E1]: no`, "error[E1]: no"],
  ["the start without an error", "warning: a\n  error", "warning: a\n  error"],
])("a message starts at %s", (_name, stderr, shown) => {
  expect(cargoMessage(stderr)).toBe(shown);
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

/** What stands around a password has none of its capitals and high digits. */
const around = fc.oneof(
  fc.stringMatching(/^[a-z0-4 .:/@#"`]{0,30}$/),
  fc.constantFrom(
    "https://a.dev:4430/x#dep@1.0.0 ",
    "ssh://git@a.dev:22/x ",
    "https://a.dev: not found ",
    "warning: ",
    "\n",
  ),
);
const host = fc.constantFrom("a.dev/x", "a.dev:22/x#dep@1.0.0", "10.0.0.1");
const user = fc.constantFrom("me", "", "me.x", "me@a.dev");
const password = fc.stringMatching(/^[A-Z5-9 @:/?#.\u00a0-]{1,60}$/);
const plainUrl = fc
  .tuple(user, password, host)
  .map(([user, password, host]) => ({
    password,
    line: `https://${user}:${password}@${host}`,
  }));
const quote = fc
  .tuple(fc.nat(12_345), fc.constantFrom("|", "| | ", "│"))
  .map(([number, bar]) => `\n${String(number).padStart(4)} ${bar} `);
const cutUrl = fc
  .tuple(plainUrl, quote, fc.nat(), fc.nat(), fc.constantFrom("...", "…"))
  .map(([{ password, line }, start, one, other, mark]) => {
    const [from, to] = [one % line.length, other % line.length].sort(
      (a, b) => a - b,
    ) as [number, number];
    const cut = `${line.slice(0, from)}${mark}${line.slice(to)}`;
    return { password, line: `${start}${cut}` };
  });

test("no piece of a password in a URL is shown", async () => {
  await fc.assert(
    fc.property(
      fc.array(around, { maxLength: 4 }),
      fc.oneof(plainUrl, cutUrl),
      fc.array(around, { maxLength: 4 }),
      (before, { password, line }, after) => {
        const parts = [...before, " ", line, '" ', ...after];
        const shown = cargoMessage(parts.join("")) ?? "";
        const pieces = Array.from(password, (_, at) =>
          password.slice(at, at + 4).trim(),
        ).filter((piece) => piece.length > 3 && /[A-Z5-9]/.test(piece));
        for (const piece of pieces) expect(shown).not.toContain(piece);
      },
    ),
    { numRuns: 2_000 },
  );
});
