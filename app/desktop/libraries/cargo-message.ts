const MOST_LINES = 20;
const MOST_CHARACTERS = 2_000;

const LINE_ENDS = /\r\n|[\r\p{Zl}\p{Zp}]/gu;
/** Unlike a control character, one of format can also reorder or hide text. */
const UNSEEN = /[^\P{Cc}\n]|\p{Cf}/gu;
/** A password is taken up to the last @, since one can break its URL. */
const CREDENTIALS = /:\/\/(?:[^/?#:]*:.*|[^/?#]*)@/g;

const FIRST_LINES = new RegExp(`^(?:.*\n){0,${MOST_LINES - 1}}.*`);
const HALF_CHARACTER = /\p{Cs}$/u;

/**
 * What Cargo says when it fails, as short, plain text: a repository's files and
 * whoever wrote them have a part in it. `null` when Cargo says nothing.
 */
export function cargoMessage(stderr: string): string | null {
  const message = stderr
    .replaceAll(LINE_ENDS, "\n")
    .replaceAll("\t", " ")
    .replaceAll(UNSEEN, "")
    .replaceAll(/\S+/g, withoutCredentials)
    .trim();
  const [lines] = FIRST_LINES.exec(message) as RegExpExecArray;
  if (lines === message && message.length <= MOST_CHARACTERS) {
    return message || null;
  }
  const kept = lines.slice(0, MOST_CHARACTERS - 1);
  return `${kept.replace(HALF_CHARACTER, "")}…`;
}

/** Looks no further than the last @: Cargo can write a very long word. */
function withoutCredentials(word: string): string {
  const end = word.lastIndexOf("@") + 1;
  return (
    word.slice(0, end).replaceAll(CREDENTIALS, "://***@") + word.slice(end)
  );
}
