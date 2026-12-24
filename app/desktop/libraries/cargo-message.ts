const MOST_LINES = 20;
const MOST_CHARACTERS = 2_000;

const LINE_ENDS = /\r\n|[\r\p{Zl}\p{Zp}]/gu;
/** Unlike a control character, one of format can also reorder or hide text. */
const UNSEEN = /[^\P{Cc}\n]|\p{Cf}/gu;

const USER = /:\/\/[^\s/?#:]*:/g;
const LONE_USER = /:\/\/[^\s/?#]*@/g;
const PORT =
  /:\/\/(?:[^\s/?#:.]*\.[^\s/?#:]*|localhost):\d{1,5}(?=[/?#]|[^\s\w]?(?:\s|$))/y;
const LAST_HOST =
  /^.*@(?!\d+(?:\.\d+){0,2}(?:[-+][\w.+-]*)?(?:[\s"'`),;:\]]|$))/;
/** Where Cargo left out the middle of a long line. */
const TO_GAP = /^.*?(?:\.{3}|…)/;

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
function withoutCredentials(whole: string): string {
  const gap = TO_GAP.exec(whole)?.[0].length ?? 0;
  // What follows a gap can be the end of a password whose URL is left out.
  const line =
    gap > 0 && whole.includes("@", gap)
      ? `${whole.slice(0, gap)}***${whole.slice(whole.lastIndexOf("@"))}`
      : whole;
  const lastAt = line.lastIndexOf("@");
  const lastHost = LAST_HOST.exec(line)?.[0].length ?? 0;
  let shown = "";
  let next = 0;
  for (const { 0: user, index } of line.matchAll(USER)) {
    const start = index + user.length;
    if (index < next) continue;
    if (gap === 0 && lastHost < start && isPort(line, index)) continue;
    const end =
      gap === 0 && lastAt >= start
        ? lastAt
        : wordEnd(line, Math.max(start, lastAt, gap));
    if (end === start) continue;
    shown += `${line.slice(next, index)}://***`;
    next = end;
  }
  return (shown + line.slice(next)).replaceAll(LONE_USER, "://***@");
}

function isPort(line: string, index: number): boolean {
  PORT.lastIndex = index;
  return PORT.test(line);
}

function wordEnd(line: string, from: number): number {
  const length = line.slice(from).search(/\s/);
  return length < 0 ? line.length : from + length;
}
