import { Text } from "@codemirror/state";
import type { Point, Spot } from "./history.ts";

/** Replaces the text between two positions, in UTF-16 units. */
export interface Change {
  from: number;
  to: number;
  insert: string;
}

const HIGH_SURROGATE = /[\uD800-\uDBFF]/;
const LOW_SURROGATE = /[\uDC00-\uDFFF]/;

/** The smallest change that gives `after` and cuts no character in two. */
export function smallestChange(
  before: string,
  after: string,
): Change | undefined {
  if (before === after) return undefined;
  const shorter = Math.min(before.length, after.length);
  let start = 0;
  while (start < shorter && before[start] === after[start]) start++;
  if (HIGH_SURROGATE.test(before.charAt(start - 1))) start--;
  let end = 0;
  while (
    end < shorter - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  ) {
    end++;
  }
  if (LOW_SURROGATE.test(before.charAt(before.length - end))) end--;
  return {
    from: start,
    to: before.length - end,
    insert: after.slice(start, after.length - end),
  };
}

/**
 * Where a position is after the change: at the same text, or in replaced text
 * at the same line and column. The start of the text stays its start.
 */
export function positionAfter(
  change: Change,
  position: number,
  before: Text,
  after: Text,
): number {
  if (position === 0 || position < change.from) return position;
  if (position >= change.to) return position + after.length - before.length;
  const { number, from } = before.lineAt(position);
  const line = after.line(Math.min(number, after.lines));
  return Math.min(line.from + position - from, line.to);
}

/** Where a place is in a text that can have changed since. */
export function positionOf({ line, column }: Point, doc: Text): number {
  const { from, to } = doc.line(Math.min(line + 1, doc.lines));
  return Math.min(from + column, to);
}

export function pointAt(position: number, doc: Text): Point {
  const { number, from } = doc.lineAt(position);
  return { line: number - 1, column: position - from };
}

/** The spot at the same text in the content that the file has now. */
export function movedTo(spot: Spot, content: { text: string }): Spot {
  if (spot.content === content) return spot;
  const before = docOf(spot.content ?? content);
  const after = docOf(content);
  const change = smallestChange(before.toString(), after.toString());
  if (!change) return { ...spot, content };
  const moved = (point: Point) =>
    pointAt(
      positionAfter(change, positionOf(point, before), before, after),
      after,
    );
  const { place, anchor, topLine } = spot;
  return {
    ...spot,
    // It counts pixels of the text before.
    scrollTop: undefined,
    place: { ...place, ...moved(place) },
    ...(anchor && { anchor: moved(anchor) }),
    ...(topLine !== undefined && {
      topLine:
        moved({ line: Math.floor(topLine), column: 0 }).line + (topLine % 1),
    }),
    content,
  };
}

const docOf = ({ text }: { text: string }) => Text.of(text.split(/\r\n?|\n/));
