export interface Heading {
  text: string;
  /** Counted from 0. */
  line: number;
}

/** The line of each heading, by the anchor that GitHub gives it. */
export function anchorsOf(headings: Heading[]): Map<string, number> {
  const lines = new Map<string, number>();
  const uses = new Map<string, number>();
  for (const { text, line } of headings) {
    const name = text.toLowerCase().replace(LEFT_OUT, "").replaceAll(" ", "-");
    if (!name) continue;
    let anchor = name;
    let used = uses.get(name) ?? 0;
    while (lines.has(anchor)) {
      used += 1;
      anchor = `${name}-${used}`;
    }
    uses.set(name, used);
    lines.set(anchor, line);
  }
  return lines;
}

const LEFT_OUT =
  /[^\p{Alphabetic}\p{Mark}\p{Decimal_Number}\p{Connector_Punctuation}\- ]/gu;
