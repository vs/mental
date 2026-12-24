import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { FileContent, HostError } from "../../host/contract.ts";
import { showIn, textsInSight } from "../support/contrast.ts";
import { colorOf, edgeColors } from "../support/pixels.ts";
import type { Answers } from "../support/recorded-host.ts";
import {
  button,
  type Disk,
  panel,
  row,
  showFiles,
  shownTab,
  tab,
  tellChanged,
} from "../support/shown-files.tsx";

const LINE_HEIGHT = 20.8;
const ABOVE_FIRST_LINE = 10;
const source = page.getByRole("textbox", { name: "Source of long.py" });

function lines(from: number, to: number): string[] {
  return Array.from(
    { length: to - from + 1 },
    (_, index) => `line_${from + index} = ${from + index}`,
  );
}

const fileOf = (...parts: string[][]) => parts.flat().join("\n");

function scroller(): HTMLElement {
  return document.querySelector(".cm-scroller") as HTMLElement;
}

function firstVisibleLine(): string | null | undefined {
  const { top } = scroller().getBoundingClientRect();
  return [...document.querySelectorAll(".cm-line")].find(
    (line) => line.getBoundingClientRect().bottom > top + 1,
  )?.textContent;
}

function cursorLine(): string | null | undefined {
  const text = getSelection()?.anchorNode?.parentElement;
  return text?.closest(".cm-line")?.textContent;
}

async function showLongFile(disk: Disk) {
  const host = await showFiles(disk);
  await row("long.py").click();
  await expect
    .element(page.getByText("line_1 = 1", { exact: true }))
    .toBeVisible();
  return host;
}

async function scrollToLine(line: number) {
  scroller().scrollTop = ABOVE_FIRST_LINE + (line - 1) * LINE_HEIGHT;
  await expect.poll(firstVisibleLine).toBe(`line_${line} = ${line}`);
}

/** A click that Playwright has to try again scrolls the line elsewhere. */
async function clickInPlace(line: string) {
  await page.getByText(line).click({ scroll: "none" });
}

test("F13 keeps the scroll position", async () => {
  const disk = { "long.py": fileOf(lines(1, 400)) };
  const host = await showLongFile(disk);
  await scrollToLine(200);

  const height = scroller().scrollHeight;
  disk["long.py"] = fileOf(lines(1, 400), ["below = True"]);
  tellChanged(host, "long.py");
  await expect
    .poll(() => scroller().scrollHeight)
    .toBeGreaterThan(height + LINE_HEIGHT / 2);
  expect(firstVisibleLine()).toBe("line_200 = 200");

  const top = scroller().scrollTop;
  disk["long.py"] = fileOf(["above = 1", "above = 2"], lines(1, 400), [
    "below = True",
  ]);
  tellChanged(host, "long.py");
  await expect
    .poll(() => scroller().scrollTop)
    .toBe(Math.round(top + 2 * LINE_HEIGHT));
  expect(firstVisibleLine()).toBe("line_200 = 200");
});

test("lines added below the end of the file don't move it", async () => {
  const disk = { "long.py": fileOf(lines(1, 400)) };
  const host = await showLongFile(disk);
  scroller().scrollTop = scroller().scrollHeight;
  await expect.element(page.getByText("line_400 = 400")).toBeVisible();
  const first = firstVisibleLine();
  const height = scroller().scrollHeight;
  disk["long.py"] = fileOf(lines(1, 500));
  tellChanged(host, "long.py");
  await expect.poll(() => scroller().scrollHeight).toBeGreaterThan(height);
  expect(firstVisibleLine()).toBe(first);
});

test("changes on both sides keep the line in sight and the cursor", async () => {
  const disk = { "long.py": fileOf(lines(1, 400)) };
  const host = await showLongFile(disk);
  await scrollToLine(200);
  await clickInPlace("line_205 = 205");
  await userEvent.keyboard("{Shift>}{ArrowLeft}{/Shift}");
  const chosen = getSelection()?.toString();
  expect(chosen).toHaveLength(1);
  const top = scroller().scrollTop;
  disk["long.py"] = fileOf(["first = 1"], lines(2, 399), ["last = 1"]);
  tellChanged(host, "long.py");
  await expect
    .poll(() => scroller().querySelector(".cm-content")?.textContent)
    .not.toContain("line_400");
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(scroller().scrollTop).toBe(top);
  expect(getSelection()?.toString()).toBe(chosen);
  expect(cursorLine()).toBe("line_205 = 205");
});

test("Windows line ends are one line end each, before and after a change", async () => {
  const text = (...parts: string[][]) => parts.flat().join("\r\n");
  const disk = { "long.py": text(lines(1, 400)) };
  const host = await showLongFile(disk);
  await scrollToLine(200);
  const { scrollTop } = scroller();
  disk["long.py"] = text(["above = 1"], lines(1, 400));
  tellChanged(host, "long.py");
  await expect
    .poll(() => scroller().scrollTop)
    .toBe(Math.round(scrollTop + LINE_HEIGHT));
  expect(firstVisibleLine()).toBe("line_200 = 200");
  disk["long.py"] = text(
    ["above = 1"],
    lines(1, 299),
    ["\u{1F600}"],
    lines(301, 400),
  );
  tellChanged(host, "long.py");
  scroller().scrollTop = 299 * LINE_HEIGHT;
  await expect.element(page.getByText("\u{1F600}")).toBeVisible();
  await expect.element(page.getByText("line_301 = 301")).toBeVisible();
});

test("each tab comes back to its line, scroll position and cursor", async () => {
  const disk = { "long.py": fileOf(lines(1, 400)), "other.py": "other = 1" };
  await showLongFile(disk);
  await tab("long.py").dblClick();
  await scrollToLine(200);
  await clickInPlace("line_205 = 205");
  await row("other.py").click();
  await expect.element(panel).toMatchTextContent("other = 1");
  await tab("long.py").click();
  await expect.poll(firstVisibleLine).toBe("line_200 = 200");
  source.element().focus();
  await expect.poll(cursorLine).toBe("line_205 = 205");
});

test("a file changed behind another tab comes back to its line", async () => {
  const text = fileOf(lines(1, 400));
  const disk = { "long.py": text, "other.py": "other = 1" };
  const read: string[] = [];
  const host = await showFiles(disk, {
    "files.read": ({ path }) => {
      read.push(path);
      const held = disk[path as keyof typeof disk];
      return { ok: true, value: { kind: "text", text: held, highlight: true } };
    },
  });
  await row("long.py").dblClick();
  await expect.element(page.getByText("line_3 = 3")).toBeVisible();
  await scrollToLine(200);
  await clickInPlace("line_205 = 205");
  await row("other.py").click();
  await expect.element(panel).toMatchTextContent("other = 1");
  read.length = 0;
  disk["long.py"] = `${"above = 1\n".repeat(10)}${text}`;
  tellChanged(host, "long.py");
  await expect.poll(() => read).toEqual(["long.py"]);

  // Gone again before the scroll of the first return is told.
  for (const name of ["long.py", "other.py"]) {
    (tab(name).element() as HTMLElement).click();
    await Promise.resolve();
  }
  await tab("long.py").click();
  await expect.poll(firstVisibleLine).toBe("line_200 = 200");
  source.element().focus();
  await expect.poll(cursorLine).toBe("line_205 = 205");
});

test("the colors follow a file that grows too large for them, and back", async () => {
  const contents = (text: string, highlight: boolean): FileContent => ({
    kind: "text",
    text,
    highlight,
  });
  const disk: Disk = { "a.py": contents("class A:\r\n  x", true) };
  const host = await showFiles(disk);
  await row("a.py").click();
  const colored = () => document.querySelectorAll(".cm-line span").length > 0;
  await expect.poll(colored).toBe(true);
  disk["a.py"] = contents("class A:\r\n  xy", false);
  tellChanged(host, "a.py");
  await expect.poll(colored).toBe(false);
  await expect.element(page.getByText("xy")).toBeVisible();
  disk["a.py"] = contents("class A:\n  xy", true);
  tellChanged(host, "a.py");
  await expect.poll(colored).toBe(true);
});

const messages: [FileContent, string][] = [
  [{ kind: "too-large", bytes: 20_000_001 }, "This file has 20,000,001 bytes"],
  [{ kind: "not-text" }, "This file isn't text"],
];
test.each(messages)(
  "a message takes the place of %o",
  async (content, message) => {
    await showFiles({ "file.bin": content });
    await row("file.bin").click();
    await expect.element(panel).toMatchTextContent(message);
    await expect.element(tab("file.bin")).toBeVisible();
  },
);

test("a deleted file's tab stays, marked, until the file is back", async () => {
  const text = fileOf(lines(1, 400));
  const disk: Disk = { "long.py": text };
  const host = await showLongFile(disk);
  await scrollToLine(200);
  await clickInPlace("line_205 = 205");
  delete disk["long.py"];
  tellChanged(host, "long.py");
  await expect.element(panel).toMatchTextContent("This file was deleted");
  await expect.element(panel).toHaveFocus();
  await expect.element(shownTab).toHaveAccessibleName("long.py deleted");
  disk["long.py"] = `above = 1\n${text}`;
  tellChanged(host, "long.py");
  await expect.poll(firstVisibleLine).toBe("line_200 = 200");
  await expect.element(shownTab).toHaveAccessibleName("long.py");
});

test("a file that can't be read says why until it can", async () => {
  const refused: HostError = { category: "unavailable", message: "No access." };
  const ok = (text: string): ReturnType<Answers["files.read"]> => ({
    ok: true,
    value: { kind: "text", text, highlight: true },
  });
  const replies = [
    { ok: false as const, error: refused },
    ok("one"),
    { ok: false as const, error: refused },
  ];
  const host = await showFiles(
    { "a.py": "" },
    { "files.read": () => replies.shift() ?? ok("two") },
  );
  await row("a.py").click();
  await expect.element(panel).toMatchTextContent(refused.message);
  await button("Try again").click();
  await expect.element(page.getByText("one")).toBeVisible();
  await expect.element(page.getByText(refused.message)).not.toBeInTheDocument();
  tellChanged(host, "a.py");
  await expect.element(page.getByText(refused.message)).toBeVisible();
  await expect.element(page.getByText("one")).toBeVisible();
  await button("Try again").click();
  await expect.element(page.getByText("two")).toBeVisible();
  await expect.element(panel).toHaveFocus();
});

test("Python and Rust are colored, and other text isn't", async () => {
  await showFiles({
    "a.py": "class Client: pass",
    "a.pyi": "class Client: pass",
    "b.rs": "pub struct Client;",
    "c.md": "class Client",
    "huge.py": { kind: "text", text: "class Client: pass", highlight: false },
  });
  const accent = async (word: string) => {
    const found = page.getByText(word, { exact: true });
    await expect.element(found).toBeVisible();
    return getComputedStyle(found.element()).color;
  };
  await row("a.py").click();
  const color = await accent("class");
  await row("a.pyi").click();
  expect(await accent("class")).toBe(color);
  await row("b.rs").click();
  expect(await accent("struct")).toBe(color);
  await row("c.md").click();
  expect(await accent("class Client")).not.toBe(color);
  await row("huge.py").click();
  expect(await accent("class Client: pass")).not.toBe(color);
});

test("the source can be read, selected and copied, not changed", async () => {
  const text = fileOf(lines(1, 1_000));
  await showLongFile({ "long.py": text });
  await expect.element(source).toHaveAttribute("aria-readonly", "true");
  await page.getByText("line_3 = 3").click();
  await userEvent.keyboard("x{Enter}{Backspace}{Delete}");
  await expect.element(page.getByText("line_3 = 3")).toBeVisible();
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}");
  const copied = new Promise<string | undefined>((resolve) => {
    addEventListener(
      "copy",
      (event) => resolve(event.clipboardData?.getData("text/plain")),
      { once: true },
    );
  });
  await userEvent.keyboard("{ControlOrMeta>}c{/ControlOrMeta}");
  expect(await copied).toBe(text);
});

test("text is found in the file", async () => {
  await showLongFile({ "long.py": fileOf(lines(1, 400)) });
  await page.getByText("line_3 = 3").click();
  await userEvent.keyboard("{ControlOrMeta>}f{/ControlOrMeta}");
  const field = page.getByRole("textbox", { name: "Find" });
  await expect.element(field).toHaveFocus();
  await userEvent.keyboard("line_300{Enter}");
  await expect.element(page.getByText("line_301 = 301")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(field).not.toBeInTheDocument();
  await expect.element(source).toHaveFocus();
});

test("a search button that is pressed keeps the theme's color", async () => {
  await showLongFile({ "long.py": fileOf(lines(1, 5)) });
  await page.getByText("line_3 = 3").click();
  await userEvent.keyboard("{ControlOrMeta>}f{/ControlOrMeta}");
  const next = button("Next").element();
  const background = () => {
    const { backgroundColor, backgroundImage } = getComputedStyle(next);
    return { backgroundColor, backgroundImage };
  };
  const rest = background();
  let pressed: ReturnType<typeof background> | undefined;
  next.addEventListener("mousedown", () => {
    pressed = background();
    expect(next.matches(":active")).toBe(true);
  });
  await button("Next").click();
  expect(pressed).toEqual(rest);
});

test("the match the search is at stands out from the others", async () => {
  await showFiles({ "long.py": "line_1 = 1\nline_1 = 1" });
  await row("long.py").click();
  await page.getByText("line_1 = 1").first().click();
  await userEvent.keyboard("{ControlOrMeta>}f{/ControlOrMeta}line_1{Enter}");
  const backgrounds = () =>
    [...document.querySelectorAll(".cm-searchMatch")].map(
      (match) => getComputedStyle(match).backgroundColor,
    );
  await expect.poll(() => new Set(backgrounds()).size).toBe(2);
});

test("the focused source has a ring around all of it", async () => {
  await showLongFile({ "long.py": fileOf(lines(1, 400)) });
  await page.getByText("line_3 = 3").click();
  await userEvent.keyboard("{ControlOrMeta>}f{/ControlOrMeta}");
  await expect.element(page.getByText("Match case")).toBeVisible();
  source.element().focus();
  const editor = document.querySelector(".cm-editor") as HTMLElement;
  editor.style.color = "var(--accent-text)";
  const accent = colorOf(getComputedStyle(editor).color);
  expect([...(await edgeColors(editor, 1))]).toEqual([accent]);
});

test.each(["light", "dark"])("source is readable in %s", async (scheme) => {
  showIn(scheme);
  const disk: Disk = {
    "a.py": '# note\nclass Client:\n    name = "one"\n    size = 1',
    "b.md": "",
    "c/b.md": "",
  };
  const host = await showFiles(disk);
  await row("c").click();
  for (const each of row("b.md").elements()) await userEvent.dblClick(each);
  delete disk["b.md"];
  tellChanged(host, "b.md");
  await expect.element(page.getByText("deleted")).toBeVisible();
  await row("a.py").click();
  await page.getByText("# note").click();
  await userEvent.keyboard("{ControlOrMeta>}f{/ControlOrMeta}Client");
  await expect.element(page.getByText("Match case")).toBeVisible();
  await expect.element(page.getByText("Client", { exact: true })).toBeVisible();
  const texts = textsInSight();
  expect(texts.length).toBeGreaterThan(15);
  expect(texts.filter(({ contrast }) => contrast < 4.5)).toEqual([]);
});
