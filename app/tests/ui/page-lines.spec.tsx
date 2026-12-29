import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { pageLines } from "../../ui/page-lines.ts";
import { pageOf } from "../../ui/state/markdown.ts";
import { row, showFiles } from "../support/shown-files.tsx";

const PARAGRAPH = Array.from({ length: 20 }, () => "some words to read");
const TEXT = [
  ...["---", "title: a", "---", ""],
  ...["# Title", "", ...PARAGRAPH, ""],
  ...["- one", "  - two", "", "> [!note] A name", "> its text", ""],
  ...["```", ...PARAGRAPH, "```", ""],
  ...["| a | b |", "|---|---|", "| c | d |", "| e | f |", ""],
  ...[
    "Seen[^1].",
    "",
    "[^1]: A note",
    "",
    ...PARAGRAPH.map((each) => `${each}\n`),
  ],
  ...["last", "", "[unseen]: address"],
];

async function openLines(text: string) {
  await showFiles({ "README.md": text });
  await row("README.md").dblClick();
  const view = page.getByRole("document", { name: "Page of README.md" });
  await expect.element(view).toHaveAttribute("aria-busy", "false");
  const shown = view.element() as HTMLElement;
  return { shown, lines: pageLines(shown, pageOf(text).lineCount) };
}

/** Where a part starts and ends, from the top of all that can be scrolled to. */
function edgesOf(shown: HTMLElement, part: Element) {
  const { top, bottom } = part.getBoundingClientRect();
  const start = shown.getBoundingClientRect().top;
  return [top - start, bottom - start] as const;
}

test("tells which line of the file is at each height, and back", async () => {
  const text = TEXT.join("\n");
  const { shown, lines } = await openLines(text);
  const at = (line: string) => text.split("\n").indexOf(line);
  const partOf = (selector: string) => shown.querySelector(selector) as Element;
  for (const [selector, first, count] of [
    ["h1", at("# Title"), 1],
    ["h1 + p", at("# Title") + 2, PARAGRAPH.length],
    ["li li p", at("  - two"), 1],
    [".callout-title", at("> [!note] A name"), 1],
    [".callout-title + p", at("> its text"), 1],
    ["pre.code", at("```") + 1, PARAGRAPH.length],
    ["thead tr", at("| a | b |"), 1],
    ["tbody tr", at("| c | d |"), 1],
    ["tr + tr", at("| e | f |"), 1],
  ] as const) {
    const [top, bottom] = edgesOf(shown, partOf(selector));
    expect(lines.lineAt(top), selector).toBeCloseTo(first);
    expect(lines.topAt(first), selector).toBeCloseTo(top);
    const middle = (top + bottom) / 2;
    expect(lines.lineAt(middle), selector).toBeCloseTo(first + count / 2);
    expect(lines.topAt(first + count / 2), selector).toBeCloseTo(middle);
  }
});

test("goes to the start and the end of a file, and never beyond", async () => {
  const { shown, lines } = await openLines(TEXT.join("\n"));
  const count = TEXT.join("\n").split("\n").length;
  expect(lines.lineAt(0)).toBe(0);
  expect(lines.lineAt(-20)).toBe(0);
  expect(lines.topAt(0)).toBe(0);
  expect(lines.lineAt(shown.scrollHeight)).toBe(count);
  expect(lines.lineAt(shown.scrollHeight + 1)).toBe(count);
  expect(lines.topAt(count)).toBe(shown.scrollHeight);
  expect(lines.topAt(count + 9)).toBe(shown.scrollHeight);
});

test("a height that is scrolled to leads back to itself", async () => {
  const { shown, lines } = await openLines(TEXT.join("\n"));
  shown.scrollTop = 333;
  let last = 0;
  for (let top = 0; top <= shown.scrollHeight; top += 7) {
    const line = lines.lineAt(top);
    expect(line).toBeGreaterThanOrEqual(last);
    last = line;
    // Lines that no part shows are at the same height, as are parts of one.
    expect(lines.lineAt(lines.topAt(line))).toBeCloseTo(line);
  }
});

test("a page without a part has its lines too", async () => {
  const { shown, lines } = await openLines("[a]: b\n\n[c]: d");
  expect(lines.lineAt(0)).toBe(0);
  expect(lines.topAt(3)).toBe(shown.scrollHeight);
});
