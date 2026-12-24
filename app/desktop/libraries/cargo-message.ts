const MOST_LINES = 20;
const MOST_CHARACTERS = 2_000;

const LINE_ENDS = /\r\n|[\r\p{Zl}\p{Zp}]/gu;
/** Unlike a control character, one of format can also reorder or hide text. */
const UNSEEN = /[^\P{Cc}\n]|\p{Cf}/gu;

/**
 * A line that Cargo quotes from a file, after its number and a bar, if it holds
 * a URL, an @ or the mark of a part that Cargo left out: a password can stand
 * in it without the rest of its URL.
 */
const RISKY_QUOTE = /^( *\d+ [|│]) .*?(?::\/\/|@|\.{3}|…).*/gm;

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
  const text = stderr
    .replaceAll(LINE_ENDS, "\n")
    .replaceAll("\t", " ")
    .replaceAll(UNSEEN, "")
    .replaceAll(RISKY_QUOTE, "$1 ***")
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
    shown += `${line.slice(next, index)}://***`;
    next = end;
  }
  return (shown + line.slice(next)).replaceAll(LONE_USER, "://***@");
}

function wordEnd(line: string, from: number): number {
  const length = line.slice(from).search(/\s/);
  return length < 0 ? line.length : from + length;
}
