import { expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import type {
  FileContent,
  Found,
  Reply,
  ViewState,
} from "../../host/contract.ts";
import type { LiveAnswers } from "../support/recorded-host.ts";
import { shared } from "../support/recorded-host.ts";
import {
  type Disk,
  row,
  showFiles,
  shownTab,
  tab,
  tellChanged,
} from "../support/shown-files.tsx";
import {
  cursorLine,
  firstVisibleLine,
  middleOf,
  mouse,
  scroller,
  selection,
} from "../support/source.ts";
import { savedTab, stateOf } from "../support/view-state.ts";

const SWITCH = "{ControlOrMeta>}e{/ControlOrMeta}";
const BACK = "{Control>}-{/Control}";
const FORWARD = "{Control>}{Shift>}-{/Shift}{/Control}";
const shownPage = page.getByRole("document", { name: /^Page of / });
const source = page.getByRole("textbox", { name: /^Source of / });
const switcher = page.getByRole("button", { name: /^Show (source|page)$/ });
const shown = () => shownPage.element() as HTMLElement;
const rowsOf = (length: number, row: (at: number) => string) =>
  Array.from({ length }, (_, at) => row(at)).join("\n");
/** Paragraphs of a line each, so that the page and the source are both long. */
const LONG = rowsOf(300, (at) => (at % 2 ? "" : `word ${at / 2}`));

async function openPage(disk: Disk = {}, answers: Partial<LiveAnswers> = {}) {
  const host = await showFiles({ "README.md": LONG, ...disk }, answers);
  await row("README.md").dblClick();
  await pageIsRead();
  return host;
}

const pageIsRead = () =>
  expect.element(shownPage).toHaveAttribute("aria-busy", "false");
/** After the browser told of the scroll, before it draws. */
const scrollIsTold = () => new Promise(requestAnimationFrame);

async function scrollPageTo(text: string) {
  page.getByText(text, { exact: true }).element().scrollIntoView();
  await scrollIsTold();
}

/** How far below the top of the page the part with this text starts. */
const depthOf = (text: string) =>
  page.getByText(text, { exact: true }).element().getBoundingClientRect().top -
  shown().getBoundingClientRect().top;

const FILLER = "\n\nbelow".repeat(60);

test.for([
  ["a list", `- item\n${rowsOf(100, (at) => `  - row ${at}`)}`, "  - row 70"],
  [
    "a table",
    `| a |\n|---|\n${rowsOf(100, (at) => `| row ${at} |`)}`,
    "| row 70 |",
  ],
  ["a quote", rowsOf(100, (at) => `> row ${at}\n>`), "> row 70"],
])("switches within %s at the line at the top", async ([, text, line]) => {
  await openPage({ "README.md": `# Title\n\n${text}${FILLER}` });
  await scrollPageTo("row 70");
  const { scrollTop } = shown();
  await switcher.click();
  await expect.element(source).toBeVisible();
  await expect.element(shownPage).not.toBeInTheDocument();
  expect(firstVisibleLine()).toBe(line);
  await userEvent.keyboard(SWITCH);
  await pageIsRead();
  expect(shown().scrollTop).toBe(scrollTop);
});

test("switches within a long paragraph at the text at the top", async () => {
  const text = rowsOf(200, (at) => `some words to read, and number ${at}`);
  await openPage({ "README.md": `${text}${FILLER}` });
  const texts = document.createTreeWalker(shown(), NodeFilter.SHOW_TEXT);
  while (!texts.nextNode()?.textContent?.includes("number 100"));
  const range = document.createRange();
  const words = texts.currentNode as Text;
  range.setStart(words, words.data.indexOf("number 100"));
  shown().scrollTop =
    range.getBoundingClientRect().top - shown().getBoundingClientRect().top;
  await scrollIsTold();
  await switcher.click();
  await expect.element(source).toBeVisible();
  const [, line] = firstVisibleLine()?.match(/number (\d+)$/) ?? [];
  expect(Math.abs(Number(line) - 100)).toBeLessThanOrEqual(4);
});

test("the source is at its very top once the page is scrolled back there", async () => {
  await openPage();
  await scrollPageTo("word 40");
  shown().scrollTop = 0;
  await scrollIsTold();
  await switcher.click();
  await expect.element(source).toBeVisible();
  expect(scroller().scrollTop).toBe(0);
});

test("the page goes to the line at the top of the source", async () => {
  await openPage();
  await switcher.click();
  await expect.element(source).toBeVisible();
  scroller().scrollTop = 0;
  const line = page.getByText("word 100", { exact: true });
  await vi.waitFor(() => {
    scroller().scrollTop += 200;
    expect(line.elements()).toHaveLength(1);
  });
  const lineTop = () => line.element().getBoundingClientRect().top;
  scroller().scrollTop += lineTop() - scroller().getBoundingClientRect().top;
  await expect.poll(firstVisibleLine).toBe("word 100");
  await scrollIsTold();
  await switcher.click();
  await pageIsRead();
  expect(Math.abs(depthOf("word 100"))).toBeLessThan(2);
});

test("a source that is too short to scroll keeps the place of its page", async () => {
  await openPage({
    "README.md": rowsOf(20, (at) => (at % 2 ? "" : "long words ".repeat(300))),
  });
  shown().scrollTop = 1200;
  await scrollIsTold();
  await switcher.click();
  await expect.element(source).toBeVisible();
  expect(scroller().scrollTop).toBe(0);
  await page
    .getByText(/^long words/)
    .first()
    .click({ scroll: "none", position: { x: 5, y: 8 } });
  await switcher.click();
  await pageIsRead();
  expect(shown().scrollTop).toBe(1200);
});

test("a page that is too short to scroll keeps the place of its source", async () => {
  await openPage({
    "README.md": rowsOf(300, (at) => (at % 10 ? "" : `word ${at / 10}`)),
  });
  await switcher.click();
  await expect.element(source).toBeVisible();
  scroller().scrollTop = 1e6;
  await scrollIsTold();
  const { scrollTop } = scroller();
  await switcher.click();
  await pageIsRead();
  const { scrollHeight, clientHeight } = shown();
  expect(shown().scrollTop).toBe(scrollHeight - clientHeight);
  await switcher.click();
  await expect.element(source).toBeVisible();
  expect(scroller().scrollTop).toBe(scrollTop);
});

test("the cursor and the selection of the source are there again", async () => {
  await openPage();
  await switcher.click();
  await expect.element(source).toBeVisible();
  await page
    .getByText("word 3", { exact: true })
    .dblClick({ scroll: "none", position: { x: 5, y: 8 } });
  expect(selection().text).toBe("word");
  await userEvent.keyboard(SWITCH);
  await expect.element(shownPage).toHaveFocus();
  shown().scrollTop = 200;
  await scrollIsTold();
  await userEvent.keyboard(SWITCH);
  await expect.element(source).toHaveFocus();
  expect(cursorLine()).toBe("word 3");
  expect(selection().text).toBe("word");
});

test("the button says what it does, in a Markdown file alone", async () => {
  const disk: Disk = { "README.md": "# Read", "a.py": "one = 1", "b.md": "" };
  const host = await showFiles(disk);
  await row("README.md").dblClick();
  await expect.element(switcher).toHaveAccessibleName("Show source");
  await expect
    .element(switcher)
    .toHaveAttribute("title", expect.stringMatching(/^Show source \(.*E\)$/));
  await switcher.click();
  await expect.element(switcher).toHaveAccessibleName("Show page");
  await expect.element(switcher).toHaveFocus();
  await row("a.py").click();
  await expect.element(source).toHaveTextContent("one = 1");
  await expect.element(switcher).not.toBeInTheDocument();
  await userEvent.keyboard(SWITCH);
  await expect.element(source).toHaveTextContent("one = 1");
  await row("b.md").click();
  await expect.element(switcher).toBeVisible();
  disk["b.md"] = { kind: "deleted" };
  tellChanged(host, "b.md");
  await expect.element(page.getByText(/This file was deleted/)).toBeVisible();
  await expect.element(switcher).not.toBeInTheDocument();
});

test("the shortcut changes nothing while a file isn't text", async () => {
  const disk: Disk = { "README.md": { kind: "not-text" } };
  const host = await showFiles(disk);
  await row("README.md").dblClick();
  await expect.element(page.getByText(/isn't text/)).toBeVisible();
  await userEvent.keyboard(SWITCH);
  disk["README.md"] = "# Read";
  tellChanged(host, "README.md");
  await expect.element(shownPage).toBeVisible();
});

test("a late answer does nothing once the view is another", async () => {
  const later = Promise.withResolvers<Reply<Found[]>>();
  const place = { repository: shared.id, path: "a.py", line: 0, column: 0 };
  const answers = { "navigation.declaration": () => later.promise };
  const host = await openPage({ "a.py": "one = 1" }, answers);
  await switcher.click();
  await page
    .getByText("word 3", { exact: true })
    .click({ scroll: "none", position: { x: 5, y: 8 } });
  await userEvent.keyboard("{F12}");
  await expect
    .poll(() => host.asked.map(([name]) => name))
    .toContain("navigation.declaration");
  await userEvent.keyboard(SWITCH);
  later.resolve({
    ok: true,
    value: [{ place, installedCopy: null, problem: null }],
  });
  await new Promise((resolve) => setTimeout(resolve, 100));
  await expect.element(shownTab).toHaveAccessibleName("README.md");
  await expect.element(tab("a.py")).not.toBeInTheDocument();
});

test("the shortcut works from the sidebar, and leaves the focus there", async () => {
  await openPage();
  await row("README.md").click();
  const focused = document.activeElement;
  expect(focused).not.toBe(document.body);
  await userEvent.keyboard(SWITCH);
  await expect.element(source).toBeVisible();
  expect(document.activeElement).toBe(focused);
  await userEvent.keyboard(SWITCH);
  await expect.element(shownPage).toBeVisible();
  expect(document.activeElement).toBe(focused);
});

test("the shortcut does nothing while a name is typed in a search", async () => {
  await openPage();
  await userEvent.keyboard("{ControlOrMeta>}p{/ControlOrMeta}");
  await expect.element(page.getByRole("dialog")).toBeVisible();
  await userEvent.keyboard(SWITCH);
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await expect.element(shownPage).toBeVisible();
});

test("each tab has a view of its own, and a new file its first one", async () => {
  await openPage({ "b.md": LONG, "c.md": LONG });
  await row("b.md").click();
  await expect.element(shownPage).toHaveAccessibleName("Page of b.md");
  await userEvent.keyboard(SWITCH);
  await expect.element(source).toHaveAccessibleName("Source of b.md");
  await tab("README.md").click();
  await expect.element(shownPage).toHaveAccessibleName("Page of README.md");
  await row("b.md").click();
  await expect.element(source).toHaveAccessibleName("Source of b.md");
  await row("c.md").click();
  await expect.element(shownPage).toHaveAccessibleName("Page of c.md");
  expect(page.getByRole("tab").elements()).toHaveLength(2);
  await row("b.md").click();
  await expect.element(shownPage).toHaveAccessibleName("Page of b.md");
});

test("Back and Forward return to the view and the place that were left", async () => {
  await openPage({ "a.py": "one = 1" });
  await scrollPageTo("word 40");
  const { scrollTop } = shown();
  await row("a.py").dblClick();
  await expect.element(source).toHaveTextContent("one = 1");
  await tab("README.md").click();
  await expect.element(shownPage).toBeVisible();
  await userEvent.keyboard(SWITCH);
  await expect.poll(firstVisibleLine).toBe("word 40");
  await userEvent.keyboard(BACK);
  await expect.element(source).toHaveTextContent("one = 1");
  await userEvent.keyboard(BACK);
  await pageIsRead();
  expect(shown().scrollTop).toBe(scrollTop);
  await userEvent.keyboard(FORWARD);
  await expect.element(source).toHaveTextContent("one = 1");
  await userEvent.keyboard(FORWARD);
  await expect.element(source).toHaveAccessibleName("Source of README.md");
  expect(firstVisibleLine()).toBe("word 40");
});

function savedBy(state: ViewState | null) {
  const saved: ViewState[] = [];
  const answers: Partial<LiveAnswers> = {
    "view.read": () => ({ ok: true, value: state }),
    "view.save": ({ state }) => {
      saved.push(state);
      return { ok: true, value: undefined };
    },
  };
  return { saved, answers };
}

test("the view and the place in it are saved", async () => {
  const { saved, answers } = savedBy(null);
  await openPage({}, answers);
  await scrollPageTo("word 40");
  await expect.poll(() => saved.at(-1)?.tabs[0]?.topLine).toBeCloseTo(80);
  expect(saved.at(-1)?.tabs[0]?.view).toBe("page");
  await switcher.click();
  await expect.poll(() => saved.at(-1)?.tabs[0]?.view).toBe("source");
  expect(saved.at(-1)?.tabs[0]?.topLine).toBeCloseTo(80);
});

test("a restart shows the view and the place that were left", async () => {
  const { answers } = savedBy(
    stateOf([
      { ...savedTab(shared.id, "README.md"), view: "page", topLine: 80 },
      { ...savedTab(shared.id, "b.md"), view: "source" },
    ]),
  );
  await showFiles({ "README.md": LONG, "b.md": LONG }, answers);
  await pageIsRead();
  expect(Math.abs(depthOf("word 40"))).toBeLessThan(2);
  await tab("b.md").click();
  await expect.element(source).toHaveAccessibleName("Source of b.md");
});

test("a change while the page shows is where it was in the source too", async () => {
  const disk = { "README.md": LONG };
  const host = await showFiles(disk);
  await row("README.md").dblClick();
  await pageIsRead();
  await scrollPageTo("word 40");
  disk["README.md"] = `new\n\nlines\n\n${LONG}`;
  tellChanged(host, "README.md");
  await vi.waitFor(() => expect(shown().textContent).toContain("lines"));
  expect(Math.abs(depthOf("word 40"))).toBeLessThan(2);
  await switcher.click();
  await expect.element(source).toBeVisible();
  expect(firstVisibleLine()).toBe("word 40");
  disk["README.md"] = LONG;
  tellChanged(host, "README.md");
  await expect.poll(() => scroller().scrollTop).toBeLessThan(80 * 20.8 + 11);
  expect(firstVisibleLine()).toBe("word 40");
  await switcher.click();
  await pageIsRead();
  expect(Math.abs(depthOf("word 40"))).toBeLessThan(2);
});

test("a page whose file grows above the limit is source until it shrinks", async () => {
  const large: FileContent = { kind: "text", text: LONG, highlight: false };
  const disk: Disk = { "README.md": LONG };
  const host = await showFiles(disk);
  await row("README.md").dblClick();
  await pageIsRead();
  await scrollPageTo("word 40");
  disk["README.md"] = large;
  tellChanged(host, "README.md");
  await expect.element(page.getByText(/files of up to 2 MB/)).toBeVisible();
  await expect.poll(firstVisibleLine).toBe("word 40");
  await expect.element(switcher).toHaveAttribute("aria-disabled", "true");
  await userEvent.keyboard(SWITCH);
  await expect.element(page.getByText(/files of up to 2 MB/)).toBeVisible();
  disk["README.md"] = LONG;
  tellChanged(host, "README.md");
  await expect.element(shownPage).toBeVisible();
  await pageIsRead();
  expect(Math.abs(depthOf("word 40"))).toBeLessThan(2);
  await expect.element(shownTab).toHaveAccessibleName(/README\.md/);
});

test("a page comes back at the line that its large source was at", async () => {
  const large = (text: string) =>
    ({ kind: "text", text, highlight: false }) as const;
  const disk: Disk = { "README.md": LONG };
  const host = await showFiles(disk);
  await row("README.md").dblClick();
  await pageIsRead();
  await scrollPageTo("word 40");
  disk["README.md"] = large(LONG);
  tellChanged(host, "README.md");
  await expect.element(page.getByText(/files of up to 2 MB/)).toBeVisible();
  const longer = `${"new\n\n".repeat(100)}${LONG}`;
  disk["README.md"] = large(longer);
  tellChanged(host, "README.md");
  await expect.poll(() => scroller().scrollTop).toBeGreaterThan(200 * 20.8);
  expect(firstVisibleLine()).toBe("word 40");
  disk["README.md"] = longer;
  tellChanged(host, "README.md");
  await expect.element(shownPage).toBeVisible();
  await pageIsRead();
  expect(Math.abs(depthOf("word 40"))).toBeLessThan(2);
});

test("the mouse selects what it is dragged over in a focused page", async () => {
  await openPage();
  shown().focus();
  const first = page.getByText("word 3", { exact: true }).element();
  const last = page.getByText("word 6", { exact: true }).element();
  const { x, y } = middleOf(first);
  const start = x - first.getBoundingClientRect().width / 2 + 1;
  await mouse("mousePressed", { x: start, y });
  await mouse("mouseMoved", middleOf(last));
  await mouse("mouseReleased", middleOf(last), 0);
  expect(getSelection()?.toString().split(/\n+/)).toEqual([
    "word 3",
    "word 4",
    "word 5",
    "word 6",
  ]);
});

test("a copy of the page is the text that it shows", async () => {
  await openPage({
    "README.md": "# Read *me*\n\nSee [a page](b.md) &amp; `it`",
  });
  shown().focus();
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}");
  expect(getSelection()?.toString().trim()).toBe("Read me\nSee a page & it");
});

test.for([
  ["the page", () => shown().focus()],
  ["the sidebar", () => row("README.md").click()],
] as const)(
  "a search from %s is in the source, at the same place",
  async ([, focus]) => {
    await openPage();
    await scrollPageTo("word 40");
    await focus();
    await userEvent.keyboard("{ControlOrMeta>}f{/ControlOrMeta}");
    const field = page.getByRole("textbox", { name: "Find" });
    await expect.element(field).toHaveFocus();
    await expect.element(shownPage).not.toBeInTheDocument();
    expect(firstVisibleLine()).toBe("word 40");
    await userEvent.keyboard("word 41{Enter}");
    await expect.poll(() => selection().text).toBe("word 41");
  },
);

test("a search from the source of a Markdown file stays in it", async () => {
  await openPage();
  shown().focus();
  await userEvent.keyboard(SWITCH);
  await expect.element(source).toHaveFocus();
  await userEvent.keyboard("{ControlOrMeta>}f{/ControlOrMeta}");
  const field = page.getByRole("textbox", { name: "Find" });
  await expect.element(field).toHaveFocus();
  await expect.element(source).toBeVisible();
  await expect.element(shownPage).not.toBeInTheDocument();
});
