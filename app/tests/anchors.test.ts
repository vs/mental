import * as fc from "fast-check";
import { expect, test } from "vitest";
import { pageOf } from "../ui/state/markdown.ts";

const anchorsOf = (text: string) => [...pageOf(text).anchors];

test.each([
  ["# Set up", "set-up"],
  ["# What's new?", "whats-new"],
  ["# A  B - C_d", "a--b---c_d"],
  ["# 1. Start & end", "1-start--end"],
  ["# `code` and **bold**, [a link](x) ~~gone~~", "code-and-bold-a-link-gone"],
  ["# Über Größe", "über-größe"],
  ["# Быстрый старт", "быстрый-старт"],
  ["# 安装 指南", "安装-指南"],
  ["# हिन्दी", "हिन्दी"],
  ["# 🚀 Launch", "-launch"],
  ["# ![logo](a.png) Name", "-name"],
  ["# <b>Raw</b> words", "raw-words"],
  ["# With a note[^1]\n\n[^1]: Said.", "with-a-note"],
  ["Two\nlines\n===", "twolines"],
  [`# ${"long".repeat(50)}`, "long".repeat(50)],
])("the anchor of %j is %s", (text, anchor) => {
  expect(anchorsOf(text)).toEqual([[anchor, 0]]);
});

test("a repeated heading gets a number that no other has", () => {
  const text = "# A\n# a\n# A-1\n# A\n# A-1";
  expect(anchorsOf(text)).toEqual([
    ["a", 0],
    ["a-1", 1],
    ["a-1-1", 2],
    ["a-2", 3],
    ["a-1-2", 4],
  ]);
});

test("headings within other blocks have anchors, in the file's order", () => {
  const text = [
    "---\ntitle: x\n---",
    "> # Quoted",
    "- # Listed\n  - ## Deeper",
    "> [!note]\n> # Called",
    "# Last",
  ].join("\n\n");
  expect(anchorsOf(text)).toEqual([
    ["quoted", 4],
    ["listed", 6],
    ["deeper", 7],
    ["called", 10],
    ["last", 12],
  ]);
});

test("a heading in a footnote, whose place isn't its line's, has none", () => {
  expect(anchorsOf("a[^1]\n\n[^1]:\n    # In it")).toEqual([]);
});

test("a heading without a letter or a digit has none", () => {
  expect(anchorsOf("# !!!\n# ?")).toEqual([]);
});

test("each heading has its own anchor, whatever they are called", async () => {
  const name = fc.oneof(
    fc.constantFrom("a", "A", "a 1", "a-1", "a-1-1", "__proto__", "size"),
    fc.stringMatching(/^[a-z][a-z -]*$/),
  );
  await fc.assert(
    fc.property(fc.array(name), (names) => {
      const lines = names.map((each) => `# ${each}`);
      const anchors = anchorsOf(lines.join("\n"));
      expect(anchors.map(([, line]) => line)).toEqual([...names.keys()]);
    }),
  );
});
