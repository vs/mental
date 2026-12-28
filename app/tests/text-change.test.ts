import { Text } from "@codemirror/state";
import * as fc from "fast-check";
import { expect, test } from "vitest";
import {
  type Change,
  movedTo,
  positionAfter,
  smallestChange,
} from "../ui/state/text-change.ts";

const applied = (text: string, { from, to, insert }: Change) =>
  text.slice(0, from) + insert + text.slice(to);
const changed = (before: string, after: string) =>
  smallestChange(before, after) ?? { from: 0, to: 0, insert: "" };
const lines = (text: string) => Text.of(text.split("\n"));

test("the same text has no change", () => {
  expect(smallestChange("same", "same")).toBeUndefined();
});

test("only what differs is replaced", () => {
  expect(smallestChange("one two", "one too")).toEqual({
    from: 5,
    to: 6,
    insert: "o",
  });
  expect(smallestChange("aa", "aaa")).toEqual({ from: 2, to: 2, insert: "a" });
  expect(smallestChange("aaa", "aa")).toEqual({ from: 2, to: 3, insert: "" });
});

test("an emoji is replaced whole", () => {
  // These two emoji share their first half, and the next two their second.
  expect(smallestChange("a\u{1F600}b", "a\u{1F601}b")).toEqual({
    from: 1,
    to: 3,
    insert: "\u{1F601}",
  });
  expect(smallestChange("a\u{1F600}b", "a\u{1FA00}b")).toEqual({
    from: 1,
    to: 3,
    insert: "\u{1FA00}",
  });
});

test("a change gives the new text and never cuts a character", async () => {
  const letters = ["a", "b", "\n", "\u{1F600}", "\u{1F601}", "\u{1FA00}"];
  const text = fc
    .array(fc.constantFrom(...letters), { maxLength: 12 })
    .map((found) => found.join(""));
  await fc.assert(
    fc.property(text, text, (before, after) => {
      const change = changed(before, after);
      expect(applied(before, change)).toBe(after);
      const replaced = before.slice(change.from, change.to);
      expect(replaced.isWellFormed()).toBe(true);
      expect(change.insert.isWellFormed()).toBe(true);
    }),
    { numRuns: 1_000 },
  );
});

test("a position outside the change stays at its text", () => {
  const before = "one\ntwo\nthree";
  const after = "one\ntwo and a half\nthree";
  const change = changed(before, after);
  const at = (position: number) =>
    positionAfter(change, position, lines(before), lines(after));
  expect(at(5)).toBe(5);
  expect(after.slice(at(before.indexOf("three")))).toBe("three");
});

test("a position inside the change keeps its line and column", () => {
  const at = (before: string, after: string, position: number) =>
    positionAfter(
      changed(before, after),
      position,
      lines(before),
      lines(after),
    );
  expect(at("a1\nsame\nb1", "a2\nsame\nb2", 5)).toBe(5);
  expect(at("a1\nlonger\nb1", "a2\nab\nb2", 7)).toBe(5);
  expect(at("a1\nb1\nc1\nd1", "a2\nd2", 7)).toBe(4);
});

test("the start of the text stays its start when lines are added there", () => {
  const change = changed("one\ntwo", "new\none\ntwo");
  const at = (position: number) =>
    positionAfter(change, position, lines("one\ntwo"), lines("new\none\ntwo"));
  expect(at(0)).toBe(0);
  expect(at(1)).toBe(5);
});

test("a spot moves with its text", () => {
  const place = { repository: "one", path: "a.md" };
  const spot = {
    place: { ...place, line: 2, column: 1 },
    anchor: { line: 1, column: 0 },
    topLine: 2.25,
    scrollTop: 40,
    content: { text: "a\r\nb\r\nsee" },
  };
  const now = { text: "new\na\nb\nsee" };
  expect(movedTo(spot, now)).toEqual({
    place: { ...place, line: 3, column: 1 },
    anchor: { line: 2, column: 0 },
    topLine: 3.25,
    content: now,
  });
  const cut = { text: "a" };
  expect(movedTo(spot, cut)).toEqual({
    place: { ...place, line: 0, column: 1 },
    anchor: { line: 0, column: 0 },
    topLine: 0.25,
    content: cut,
  });
});

test("a spot without a selection or a top line gets none", () => {
  const place = { repository: "one", path: "a.md", line: 1, column: 0 };
  const now = { text: "new\na\nb" };
  expect(movedTo({ place, content: { text: "a\nb" } }, now)).toEqual({
    place: { ...place, line: 2 },
    content: now,
  });
});

test.each([
  ["whose text isn't known", undefined],
  ["in the same text", { text: "a\nb" }],
  ["in the same text with other line ends", { text: "a\r\nb" }],
])("a spot %s stays at its lines", (_, content) => {
  const place = { repository: "one", path: "a.md", line: 9, column: 9 };
  const now = { text: "a\nb" };
  const spot = { place, topLine: 9.5, scrollTop: 40, content };
  expect(movedTo(spot, now)).toEqual({ ...spot, content: now });
});
