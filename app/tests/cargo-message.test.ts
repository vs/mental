import * as fc from "fast-check";
import { expect, test } from "vitest";
import { cargoMessage } from "../desktop/libraries/cargo-message.ts";

test.each([
  ["Cargo's words", "error: no key\n\nCaused by:\n  no\n", undefined],
  ["Windows' line ends", "error: no\r\n  |\r\n", "error: no\n  |"],
  ["a line written over", "10%\r20%", "10%\n20%"],
  ["Unicode's line ends", "one\u2028two\u2029three", "one\ntwo\nthree"],
  ["tabs", "1 |\ta = 1", "1 | a = 1"],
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

const quoted = (line: string) => `error: bad\n --> Cargo.toml:7:1\n7 | ${line}`;

test.each([
  ["its name and a string", 'token = "SE CRET" x', "token = ***"],
  ["a name without spaces around the sign", "token='SECRET'", "token=***"],
  ["a string with escaped quotes", '"token" = "SE\\"CRET"', '"token" = ***'],
  ["a string that isn't closed", 'password = "SE CRET', "password = ***"],
  ["a word that isn't quoted", "passwd = SE CRET", "passwd = ***"],
  ["a name of several parts", 'a . api_token = "S" x', "a . api_token = ***"],
  ["a name in capitals", 'GITHUB_TOKEN = "S" x', "GITHUB_TOKEN = ***"],
  ["a name in camel case", 'authTokenValue = "S"', "authTokenValue = ***"],
  ["a name in one word", 'authtoken2 = "S" x', "authtoken2 = ***"],
  ["a name in the plural", 'secrets = ["S", "T"', "secrets = ***"],
  ["a key as in api-key", 'api-key = "S" x', "api-key = ***"],
  ["a key in one word", 'APIKEY = "S" x', "APIKEY = ***"],
  ["a key to access", 'accesskey = "S"', "accesskey = ***"],
  ["a key to authorize", 'authkey = "S"', "authkey = ***"],
  ["a private key", 'privatekey = "S"', "privatekey = ***"],
  ["a secret key", 'secretkey = "S"', "secretkey = ***"],
  ["a key to sign", 'signingkey = "S"', "signingkey = ***"],
  ["a passphrase", 'PASSPHRASE = "S" x', "PASSPHRASE = ***"],
  ["a short name", 'DB_PWD = "S" x', "DB_PWD = ***"],
  ["a quoted part", 'tokens."a.dev" = "S" x', 'tokens."a.dev" = ***'],
  ["two of them", "token.'a'.\"b\" = 'S' x", "token.'a'.\"b\" = ***"],
  ["a part after a quoted one", '"token".a = "S" x', '"token".a = ***'],
  ["an option", 'a = "b --token S -c" x', 'a = "b --token ***'],
  ["two options", "a = 'b --c d --api-key  S'", "a = 'b --c d --api-key  ***"],
  ["an option in a list", 'a = ["--token" , "S"', 'a = ["--token" , ***'],
  ["an option in capitals", 'a = "--PASSWORD S"', 'a = "--PASSWORD ***'],
  ["a key in camel case", 'signingKey = "S" x', "signingKey = ***"],
  ["a quoted name with spaces", '"my api key" = "S"', '"my api key" = ***'],
  [
    "an inline table",
    'a = { b = 1, token = "S", c = }',
    "a = { b = 1, token = ***",
  ],
  [
    "a list",
    'credential-provider = ["cargo:x", "S"',
    "credential-provider = ***",
  ],
  ["the end of a cut string", '...CRET", b = }', "***"],
  ["the next line of a string", "SECRET line", "***"],
  ["the end of a string over lines", 'SECRET""" x', "***"],
  ["the end of one in base64", "U0VDUkVU==", "***"],
  ["one string of a list", '  "SECRET",', "***"],
  ["one list of a list", '["SECRET"],', "***"],
])("%s: no value of a secret is quoted", (_name, line, shown) => {
  expect(cargoMessage(quoted(line))).toBe(quoted(shown));
});

test.each([
  ["a dependency", 'tokenizers = "0.20" x'],
  ["another", 'secrecy = { version = "0.8", x = }'],
  ["one like a key", "keyring = 3"],
  ["a key that is no secret", '"key" = "a" x'],
  ["a word that ends like a key", 'monkey = "a" x'],
  ["a word for a string", "edition = foo"],
  ["a table", "[dependencies.token]"],
  ["a list of tables", '[[target."cfg(unix)".token]] x'],
  ["a table that isn't closed", "[dependencies"],
  ["the end of a list", "  ] }, x"],
  ["the start of a merge conflict", "<<<<<<< HEAD"],
  ["its middle", "======="],
  ["its end", ">>>>>>> a branch"],
  ["an option for a file", 'a = "b --key c --token-file d" x'],
  ["words with dashes", 'a = "b--token c" x'],
  ["an empty line", ""],
  ["a secret without a value", "token ="],
])("%s: a quoted line stays whole", (_name, line) => {
  expect(cargoMessage(`${quoted(line)}\n  | ^`)).toBe(`${quoted(line)}\n  | ^`);
});

test("a string over lines is hidden, whatever its lines look like", () => {
  const said = (line: string) =>
    `error: bad\n4 | ${line}\n  invalid multi-line basic string`;
  expect(cargoMessage(said('user = "SECRET"'))).toBe(said("***"));
});

test.each([
  [
    "an argument",
    'error: value of `x.token="SE CRET` as a key\n\nCaused by:\n  expected `"`',
    'error: value of `x.token=***` as a key\n\nCaused by:\n  expected `"`',
  ],
  [
    "an argument over lines",
    'error: value of `x.token="""\nSE\n\nCRET` as a key\n  no "',
    'error: value of `x.token=***` as a key\n  no "',
  ],
  [
    "an argument with a backtick",
    "error: value of `x.token=SE`CRET` as a key",
    "error: value of `x.token=***` as a key",
  ],
  ["an argument that isn't closed", "a `token=SE\nCRET\nx", "a `token=***"],
  [
    "a command",
    "error: `A=1 CARGO_REGISTRIES_X_TOKEN='S T' rustc -vV` (exit status: 1)",
    "error: `A=1 CARGO_REGISTRIES_X_TOKEN=***` (exit status: 1)",
  ],
  ["two of them", "`a token=S` or token=T\nx", "`a token=***` or token=***\nx"],
  ["JSON", '{"token":"S\\"T","a":1}\nx', '{"token":***\nx'],
  ["a colon", "password: SE CRET\nx", "password: ***\nx"],
  ["a string over lines", 'token = """\nS\nT""" U\nx', "token = ***\nx"],
  [
    "one with a name in it",
    'token = """\npassword=S\nSECRET"""\nx',
    "token = ***\nx",
  ],
  ["one after a lone backtick", "a `b\ntoken=S\n`c", "a `b\ntoken=***\n`c"],
  ["another over lines", "token='S\nT' U\nx", "token=***\nx"],
  ["one with a quote in it", 'token="S\\"\nT" U\nx', "token=***\nx"],
  ["one that ends in a backslash", 'token="S\\\\"\nx', "token=***\nx"],
  ["one that has no escapes", "token='S\\' T\nx", "token=***\nx"],
  ["one with quotes in it", 'token="""S"\nT""" U\nx', "token=***\nx"],
  ["one that isn't closed", 'token="S\nT', "token=***"],
  [
    "one in a URL",
    "at https://a.dev/?token=S&b=T",
    "at https://a.dev/?token=***",
  ],
  ["one in a password", "https://me:p w token=S@a.dev/x", "https://***@"],
  ["a password in one", 'token="a://b:c@d e"', "token=***@"],
  ["a string in a name's place", '"a token=S" = 1', '"a token=***'],
])("%s: no value of a secret is told", (_name, stderr, shown) => {
  expect(cargoMessage(stderr)).toBe(shown);
});

test.each([
  "error: no token found, please run `cargo login`",
  "error: credential provider `cargo:token` failed action `get`",
  "Authorization: Bearer x",
  "error: error in environment variable `CARGO_REGISTRY_TOKEN`: could not load config key `registry.token`",
  "error: error in /a/.cargo/config.toml: could not load config key `registries.x.token`\n\nCaused by:\n  error in /a/.cargo/config.toml: `registries.x.token` expected a string, but found a integer",
  "error: registry.token cannot be set through --config for security reasons",
  "error: failed to parse manifest at `/a/Cargo.toml`\n\nCaused by:\n  feature `token` includes `dep:nokey`, but `nokey` is not listed as a dependency",
  "error: failed to parse manifest at `/a/Cargo.toml`\n\nCaused by:\n  failed to parse the version requirement `0.20..x` for dependency `tokenizers`",
  "error: no matching package named `keyring` found\nlocation searched: crates.io index\nrequired by package `my-token v0.1.0 (/me/api-token)`",
  "warning: unused manifest key: package.token",
  "error: cannot create the lock file /secret/Cargo.lock because --locked was passed to prevent this\nhelp: to generate the lock file without accessing the network, remove the --locked flag and use --offline instead.",
  "thread 'main' panicked at cargo::util::credential::process",
  "error: value of `x.token=` as a key",
  "error: empty token:\n  why",
])("Cargo's own words stay whole: %s", (stderr) => {
  expect(cargoMessage(stderr)).toBe(stderr);
});

const secretName = fc
  .tuple(
    fc.constantFrom("", "x.", "my_", "CARGO_REGISTRIES_X_", "github-"),
    fc.constantFrom(
      ...["token", "password", "passwd", "passphrase", "pwd"],
      ...["secret", "credential", "api-key"],
    ),
    fc.constantFrom("", "s", "_2", "-value"),
    fc.boolean(),
    fc.constantFrom("", '"', "'"),
  )
  .map(([before, word, after, isUpper, quote]) => {
    const name = `${before}${word}${after}`;
    return `${quote}${isUpper ? name.toUpperCase() : name}${quote}`;
  });
const sign = fc.constantFrom("=", " = ", ":", ": ", " : ");
/** Its capitals and high digits stand nowhere else in these messages. */
const secretLine = fc.stringMatching(
  /^[Q-Z5-9][Q-Z5-9 @:/?#.,='"\\[\]{}]{0,40}$/,
);
const delimiters = fc.constantFrom("", '"', "'", '"""', "'''");
const named = fc.tuple(secretName, sign, delimiters);

/** A string that ends where TOML or a shell ends it. */
const literal = (value: string, delimiter: string) => {
  const inside = value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', delimiter.startsWith('"') ? '\\"' : '"')
    .replaceAll("'", delimiter.startsWith("'") ? "" : "'");
  return `${delimiter}${inside}${delimiter}`;
};
const inFile = fc
  .tuple(named, secretLine, fc.nat(60), fc.boolean())
  .map(([[name, sign, delimiter], value, cut, isCut]) => {
    const line = `a = { ${name}${sign}${literal(value, delimiter)}, b = }`;
    return `7 | ${isCut ? `...${line.slice(cut)}` : line}\n  |  ^\n  no`;
  });
const inFileOverLines = fc
  .array(secretLine, { minLength: 1, maxLength: 3 })
  .map((lines) => {
    const quote = lines.map((line, at) => `${at + 7} | ${line}`).join("\n");
    return `${quote}\n  |  ^\n  invalid multi-line literal string`;
  });
const inWords = fc
  .tuple(named, fc.array(secretLine, { minLength: 1, maxLength: 3 }))
  .map(([[name, sign, delimiter], lines]) => {
    const value = lines.join(delimiter === "" ? " " : "\n");
    return `value ${name}${sign}${literal(value, delimiter)}\n  no`;
  });
const inArgument = fc
  .tuple(named, fc.array(secretLine, { minLength: 1, maxLength: 3 }))
  .map(
    ([[name, sign, delimiter], lines]) =>
      `value of \`${name}${sign}${delimiter}${lines.join("\n")}\` as a key\n  no`,
  );

const NAMES =
  /X\.|MY_|CARGO_REGISTRIES_X_|GITHUB-|(?:TOKEN|PASSWORD|PASSWD|PASSPHRASE|PWD|SECRET|CREDENTIAL|API-KEY)(?:S|-VALUE)?/g;

test("no piece of a secret's value is shown, and the reason is", async () => {
  await fc.assert(
    fc.property(
      fc.oneof(inFile, inFileOverLines, inWords, inArgument),
      (said) => {
        const shown = cargoMessage(`error: bad\n${said}`) ?? "";
        expect(shown).toMatch(/^error: bad\n/);
        expect(shown).toMatch(/\n {2}(no|invalid multi-line literal string)$/);
        const without = shown.replaceAll(NAMES, "");
        expect(without.replaceAll(/^ *\d+ \|/gm, "")).not.toMatch(/[Q-Z5-9]/);
      },
    ),
    { numRuns: 5_000 },
  );
});

test("a message that a repository fills takes no longer for its length", async () => {
  const start = fc.constantFrom(
    "7 | ",
    "7 | a",
    "a",
    "`token=",
    'token="',
    "7 | a = ",
  );
  const part = fc.oneof(
    fc.constantFrom("token", "=", ":", " ", '"', "'", '"""', "`", "\n", "\\"),
    fc.constantFrom(
      "a",
      "a.",
      "key",
      "-",
      "--",
      "7 | ",
      "[",
      "://",
      "@",
      "1",
      "...",
    ),
  );
  await fc.assert(
    fc.property(
      start,
      fc.array(part, { minLength: 1, maxLength: 6 }),
      (start, parts) => {
        const unit = parts.join("");
        const said = `${start}${unit.repeat(200_000 / unit.length)}x`;
        const before = performance.now();
        cargoMessage(said);
        expect(performance.now() - before).toBeLessThan(1_000);
      },
    ),
    {
      numRuns: 200,
      examples: [
        ["7 | ", [" "]],
        ["7 | a = ", ["-"]],
      ],
    },
  );
}, 60_000);
