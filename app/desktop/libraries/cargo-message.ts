const MOST_LINES = 20;
const MOST_CHARACTERS = 2_000;
const MARK = "***";

const LINE_ENDS = /\r\n|[\r\p{Zl}\p{Zp}]/gu;
/** Unlike a control character, one of format can also reorder or hide text. */
const UNSEEN = /[^\P{Cc}\n]|\p{Cf}/gu;

/**
 * A line that Cargo quotes from a file, after its number and a bar, if it holds
 * a URL, an @ or the mark of a part that Cargo left out: a password can stand
 * in it without the rest of its URL.
 */
const RISKY_QUOTE = /^( *\d+ [|│]) .*?(?::\/\/|@|\.{3}|…).*/gm;
const QUOTE = /^( *\d+ [|│] )(.+)/gm;
/**
 * A table, a name with a value, the end of a list or the mark of a merge
 * conflict. Any other quoted line can be one of a string over several lines,
 * whose name Cargo doesn't quote.
 */
const PLAIN_QUOTE =
  /^[| ]*(?![| ])(?:$|<{7} |={7}$|>{7} |[\]}][^"']*$|\[\[?[\w-]|[\w."' -]+=(?= *["'\w[{+-])|[\w."' -]* = *$)/;
const STRING_OVER_LINES = "multi-line";

/**
 * A name or a part of one with quotes, group 1, with the sign and spaces before
 * its value, group 2.
 */
const NAME =
  /\n|`|("[^"`=:\n]*"|'[^'`=:\n]*'|[\w.-]+)(["']? *(?:=|:(?!:)) *(?=\S))?/g;
const CAMEL_CASE = /(?<=[a-z\d])(?=[A-Z])/;
const SECRETS =
  "token|password|passwd|passphrase|pwd|secret|credential|(?:api|access|auth|private|secret|signing)key";
const SECRET_WORD = new RegExp(`(?:${SECRETS})s?\\d*$`, "i");
/** An option with its value after a space, or in a list after a comma. */
const SECRET_OPTION = new RegExp(
  `((?<![\\w-])--[\\w-]*(?:${SECRETS}|-key)s?["']?(?: *, *| +)).+`,
  "gi",
);
const KEY = /^keys?\d*$/i;
const STRING_PART = /\\["\\]|["']/g;
const STRING_START = /"""|'''|["']/y;

/** The start of a URL up to a port, which is group 1, or to its user's colon. */
const PORT_OR_USER =
  /:\/\/(?:(?:[^\s/?#:.]*\.[^\s/?#:]*|localhost):(\d{1,5})(?=[/?#]|\W?(?:\s|$))|[^\s/?#:]*:)/g;
const LONE_USER = /:\/\/[^\s/?#]*@/g;
/** Up to the last @ that no version follows, as one does in `dep@1.0.0`. */
const LAST_HOST = /^.*@(?!\d+\.\d+\.\d+(?![\w.]))/;

const FIRST_LINES = new RegExp(`^(?:.*\n){0,${MOST_LINES - 1}}.*`);
const HALF_CHARACTER = /\p{Cs}$/u;

/**
 * What Cargo says when it fails, as short, plain text: a repository's files and
 * whoever wrote them have a part in it. `null` when Cargo says nothing.
 */
export function cargoMessage(stderr: string): string | null {
  const plain = stderr
    .replaceAll(LINE_ENDS, "\n")
    .replaceAll("\t", " ")
    .replaceAll(UNSEEN, "")
    .replaceAll(RISKY_QUOTE, `$1 ${MARK}`);
  const isOverLines = plain.includes(STRING_OVER_LINES);
  const quotes = plain.replaceAll(QUOTE, (_, number: string, line: string) =>
    isOverLines || !PLAIN_QUOTE.test(line)
      ? number + MARK
      : number +
        withoutSecrets(line, () => line.length).replaceAll(
          SECRET_OPTION,
          `$1${MARK}`,
        ),
  );
  const text = withoutSecrets(quotes, valueEnd)
    .replaceAll(/.+/g, withoutCredentials)
    .trim();
  // Warnings come first, and enough of them would leave no line for the error.
  const message = text.slice(Math.max(0, text.search(/^error/m)));
  const [lines] = FIRST_LINES.exec(message) as RegExpExecArray;
  if (lines === message && message.length <= MOST_CHARACTERS) {
    return message || null;
  }
  const kept = lines.slice(0, MOST_CHARACTERS - 1);
  return `${kept.replace(HALF_CHARACTER, "")}…`;
}

/** Masks each value that follows the name of a secret. */
function withoutSecrets(
  text: string,
  endOf: (text: string, start: number, isInBackticks: boolean) => number,
): string {
  let shown = "";
  let next = 0;
  let isInBackticks = false;
  let isSecretKey = false;
  let keyEnd = 0;
  for (const { 0: part, 1: name = "", 2: sign, index } of text.matchAll(NAME)) {
    if (index < next) continue;
    isInBackticks =
      part === "`" ? !isInBackticks : isInBackticks && part !== "\n";
    isSecretKey = isSecret(name) || (isSecretKey && index === keyEnd);
    keyEnd = index + part.length;
    if (!(sign && isSecretKey)) continue;
    if (isInBackticks && text[keyEnd] === "`") continue;
    const end = endOf(text, keyEnd, isInBackticks);
    shown += text.slice(next, keyEnd) + markOf(text.slice(keyEnd, end));
    next = end;
  }
  return shown + text.slice(next);
}

/** Keeps an @, since the password of a URL ends at the last one of its line. */
function markOf(value: string): string {
  return value.includes("@") ? `${MARK}@` : MARK;
}

function isSecret(name: string): boolean {
  return name
    .split(/[^a-z\d]+/i)
    .filter(Boolean)
    .flatMap((part) => part.split(CAMEL_CASE))
    .some((word, at) => SECRET_WORD.test(word) || (at > 0 && KEY.test(word)));
}

/**
 * The end of the line on which the value's string ends, or the last backtick
 * there if the value stands in backticks. A string without an end takes all.
 */
function valueEnd(text: string, start: number, isInBackticks: boolean): number {
  if (isInBackticks) {
    const close = text.indexOf("`", start);
    return close < 0
      ? text.length
      : text.lastIndexOf("`", lineEnd(text, close));
  }
  STRING_START.lastIndex = start;
  const quote = STRING_START.exec(text)?.[0];
  if (quote === undefined) return lineEnd(text, start);
  const rest = start + quote.length;
  for (const { index } of text.slice(rest).matchAll(STRING_PART)) {
    if (text.startsWith(quote, rest + index)) {
      return lineEnd(text, rest + index);
    }
  }
  return text.length;
}

function lineEnd(text: string, from: number): number {
  const end = text.indexOf("\n", from);
  return end < 0 ? text.length : end;
}

/**
 * Masks the user and password of each URL in a line. A password can hold any
 * character, so it is taken up to the line's last @, or without one to the end
 * of the word. What could be a password or a port is masked.
 */
function withoutCredentials(line: string): string {
  const lastAt = line.lastIndexOf("@");
  const lastHost = LAST_HOST.exec(line)?.[0].length ?? 0;
  let shown = "";
  let next = 0;
  for (const { 0: url, 1: port, index } of line.matchAll(PORT_OR_USER)) {
    const start = index + url.length;
    if (index < next || (port && lastHost < start)) continue;
    const end = lastAt >= start ? lastAt : wordEnd(line, start);
    if (end === start) continue;
    shown += `${line.slice(next, index)}://${MARK}`;
    next = end;
  }
  return (shown + line.slice(next)).replaceAll(LONE_USER, `://${MARK}@`);
}

function wordEnd(line: string, from: number): number {
  const length = line.slice(from).search(/\s/);
  return length < 0 ? line.length : from + length;
}
