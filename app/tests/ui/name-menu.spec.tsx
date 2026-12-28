import { beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";
import type { Found, HostError, Reply } from "../../host/contract.ts";
import { showIn, textsInSight } from "../support/contrast.ts";
import {
  type LiveAnswers,
  type RecordedHost,
  services,
  shared,
} from "../support/recorded-host.ts";
import {
  button,
  type Disk,
  row,
  showFiles,
  shownTab,
  tab,
  tellChanged,
} from "../support/shown-files.tsx";
import {
  cursorLine,
  fileOf,
  lines,
  scroller,
  scrollToLine,
} from "../support/source.ts";
import { workspaceList } from "../support/workspace-list.ts";

beforeEach(() => page.viewport(1280, 800));

const PYTHON = fileOf([
  "from shared import Client",
  "first = Client  # why there",
  'text = "words " + first',
  'told = f"{first} then"',
  "    ",
  "def load(self): return None",
  "class Kept: count = 12",
  "type Alias = int",
]);
const RUST = fileOf([
  "use crate::client;",
  "/// said of it",
  'fn load(&self) -> u8 { call("words", self) }',
  "fn told() { say!(let given) }",
]);

const disk = (): Disk => ({
  "a.py": PYTHON,
  "b.py": fileOf(lines(1, 200)),
  "c.rs": RUST,
  "d.txt": "Plain words",
});

const names = ["Go to declaration", "Find usages", "Show signature"];
const menu = page.getByRole("menu");
const items = menu.getByRole("menuitem");
const item = (name: string) => items.filter({ hasText: name });
const tip = page.getByRole("tooltip");
const source = page.getByRole("textbox", { name: /^Source of/ });

const isMac = navigator.platform.startsWith("Mac");

async function open(
  file: string,
  answers: Partial<LiveAnswers> = {},
  files: Disk = disk(),
) {
  const host = await showFiles(files, answers);
  await row(file).dblClick();
  await expect.element(source).toBeVisible();
  return host;
}

type Click = NonNullable<Parameters<typeof userEvent.click>[1]>;
const right: Click = { button: "right" };

/** Clicks in the middle of a word of the shown source. */
async function clickOn(line: string, word: string, click: Click = right) {
  const shown = page.getByText(line, { exact: true });
  await expect.element(shown).toBeVisible();
  const { left, top } = shown.element().getBoundingClientRect();
  const { x, y } = middleOf(shown.element(), line.indexOf(word), word.length);
  const position = { x: x - left, y: y - top };
  await shown.click({ ...click, position, scroll: "none" });
}

function middleOf(line: Element, from: number, length: number) {
  const texts = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let before = 0;
  while (texts.nextNode()) {
    const text = texts.currentNode as Text;
    if (from >= before && from < before + text.length) {
      range.setStart(text, from - before);
      range.setEnd(text, Math.min(from - before + length, text.length));
    }
    before += text.length;
  }
  const { left, top, width, height } = range.getBoundingClientRect();
  return { x: left + width / 2, y: top + height / 2 };
}

/** Only macOS makes the click for a menu of one with Control held. */
async function clickWithControl(line: string, word: string) {
  if (isMac) return clickOn(line, word, { modifiers: ["Control"] });
  const shown = page.getByText(line, { exact: true }).element();
  const { x, y } = middleOf(shown, line.indexOf(word), word.length);
  const at = { clientX: x, clientY: y, bubbles: true, cancelable: true };
  shown.dispatchEvent(new MouseEvent("contextmenu", { ...at, ctrlKey: true }));
}

const asked = (host: RecordedHost, name: keyof LiveAnswers) =>
  host.asked.filter(([each]) => each === name).map(([, params]) => params);

/** Time for a menu, or an answer, that must not come. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

const first = { repository: shared.id, path: "a.py", line: 1, column: 0 };
const client = { ...first, column: 8 };

describe("F20 offers a name's actions", () => {
  test.each([
    ["a right-click", clickOn],
    ["a click with Control held", clickWithControl],
  ])("for %s on a name, with their shortcuts", async (_, click) => {
    const host = await open("a.py");
    await clickOn("def load(self): return None", "load", {});
    await click("first = Client  # why there", "Client");
    await expect.element(menu).toHaveAccessibleName("Actions for Client");
    const shortcuts = ["F12", "⇧F12", isMac ? "⌘I" : "Ctrl+I"];
    if (!isMac) shortcuts[1] = "Shift+F12";
    expect(items.elements().map((each) => each.textContent)).toEqual(
      names.map((name, at) => `${name}${shortcuts[at]}`),
    );
    await expect
      .element(items.first())
      .toHaveAccessibleName("Go to declaration, F12");
    expect(asked(host, "navigation.declaration")).toEqual([]);

    await item("Go to declaration").click();
    await expect
      .poll(() => asked(host, "navigation.declaration"))
      .toEqual([client]);
    await expect.element(menu).not.toBeInTheDocument();
  });

  test("and each acts at that name", async () => {
    const host = await open("a.py", {
      "navigation.hover": () => ({ ok: true, value: "class Client" }),
    });
    await clickOn("def load(self): return None", "load", {});
    await clickOn("first = Client  # why there", "Client");
    await item("Show signature").click();
    await expect.element(tip).toHaveTextContent("class Client");
    expect(asked(host, "navigation.hover")).toEqual([client]);
    await expect.element(source).toHaveFocus();

    await clickOn("def load(self): return None", "load", {});
    await clickOn("first = Client  # why there", "first");
    await item("Find usages").click();
    await expect
      .poll(() => asked(host, "usages.find"))
      .toEqual([expect.objectContaining({ place: first })]);
  });
});

test.each([
  ["a comment", "a.py", "first = Client  # why there", "why"],
  ["a string", "a.py", 'text = "words " + first', "words"],
  ["the text of an f-string", "a.py", 'told = f"{first} then"', "then"],
  ["a keyword", "a.py", "def load(self): return None", "return"],
  ["the type of an alias", "a.py", "type Alias = int", "type"],
  ["a constant", "a.py", "def load(self): return None", "None"],
  ["a number", "a.py", "class Kept: count = 12", "12"],
  ["a sign", "a.py", "class Kept: count = 12", "="],
  ["a comment of Rust", "c.rs", "/// said of it", "said"],
  [
    "a string of Rust",
    "c.rs",
    'fn load(&self) -> u8 { call("words", self) }',
    "words",
  ],
])("no menu opens in %s", async (_, file, line, word) => {
  await open(file);
  await clickOn(line, word);
  await settle();
  await expect.element(menu).not.toBeInTheDocument();
});

test.each([
  ["beside a line", { x: 700, y: 20 }],
  ["in an empty line", { x: 100, y: 104 }],
  ["below the text", { x: 100, y: 600 }],
])("no menu opens %s", async (_, position) => {
  await open("a.py");
  await page.elementLocator(scroller()).click({ ...right, position });
  await settle();
  await expect.element(menu).not.toBeInTheDocument();
});

test.each([
  ["inside an f-string", "a.py", 'told = f"{first} then"', "first"],
  ["that is a parameter", "a.py", "def load(self): return None", "self"],
  [
    "that is the self of Rust",
    "c.rs",
    'fn load(&self) -> u8 { call("words", self) }',
    "self",
  ],
  [
    "in the body of a Rust macro, where any word can be one",
    "c.rs",
    "fn told() { say!(let given) }",
    "let",
  ],
  ["in a file without highlighting", "d.txt", "Plain words", "words"],
])("the menu opens on a name %s", async (_, file, line, word) => {
  await open(file);
  await clickOn(line, word);
  await expect.element(menu).toHaveAccessibleName(`Actions for ${word}`);
});

test("a click with Control and Command opens the menu, and doesn't jump", async () => {
  const host = await open("a.py");
  await clickOn("first = Client  # why there", "Client", {
    ...(isMac ? {} : right),
    modifiers: ["Control", "Meta"],
  });
  await expect.element(menu).toBeVisible();
  await settle();
  expect(asked(host, "navigation.declaration")).toEqual([]);
});

test("where Control asks for no menu, it places the cursor and selects", async () => {
  const platform = vi.spyOn(navigator, "platform", "get");
  onTestFinished(() => platform.mockRestore());
  platform.mockReturnValue("Linux x86_64");
  await open("b.py");
  const send = (type: string, line: string, x: number) => {
    const shown = page.getByText(line, { exact: true }).element();
    const { left, top } = shown.getBoundingClientRect();
    shown.dispatchEvent(
      new MouseEvent(type, {
        clientX: left + x,
        clientY: top + 10,
        ctrlKey: true,
        buttons: type === "mouseup" ? 0 : 1,
        detail: 1,
        bubbles: true,
        cancelable: true,
      }),
    );
  };
  send("mousedown", "line_5 = 5", 20);
  await expect.poll(cursorLine).toBe("line_5 = 5");
  send("mousemove", "line_7 = 7", 60);
  send("mouseup", "line_7 = 7", 60);
  await expect.poll(() => String(getSelection())).toMatch(/line_6 = 6/);
});

test.each([
  ["one declaration", 1],
  ["several declarations", 2],
])("a jump under way to %s is dropped for the menu", async (_, count) => {
  const later = Promise.withResolvers<Reply<Found[]>>();
  const host = await open("a.py", {
    "navigation.declaration": () => later.promise,
  });
  await clickOn("def load(self): return None", "load", {});
  await userEvent.keyboard("{F12}");
  await expect
    .poll(() => asked(host, "navigation.declaration"))
    .toHaveLength(1);
  await clickOn("first = Client  # why there", "Client");
  await expect.element(menu).toBeVisible();
  const value = [4, 5].slice(0, count).map((line) => ({
    place: { ...first, path: "b.py", line },
    installedCopy: null,
    problem: null,
  }));
  later.resolve({ ok: true, value });
  await settle();
  await expect.element(menu).toHaveAccessibleName("Actions for Client");
  await expect.element(shownTab).toHaveAccessibleName("a.py");
});

test("a press that is dragged on acts at the name it began on", async () => {
  const host = await open("a.py");
  const line = page.getByText("first = Client  # why there").element();
  const { x, y } = middleOf(line, 0, 5);
  const press = isMac ? { button: "left", modifiers: 2 } : { button: "right" };
  const send = (type: string, at: { x: number; y: number }) =>
    cdp().send("Input.dispatchMouseEvent", {
      type,
      ...at,
      ...press,
      buttons: isMac ? 1 : 2,
      clickCount: 1,
    } as never);
  await send("mousePressed", { x, y });
  await expect.element(menu).toBeVisible();
  await send("mouseMoved", { x: x + 90, y: y + 80 });
  await send("mouseReleased", { x: x + 90, y: y + 300 });
  await expect.element(menu).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await expect
    .poll(() => asked(host, "navigation.declaration"))
    .toEqual([first]);
});

test("another right-click moves the menu to its name", async () => {
  await open("a.py");
  await clickOn("first = Client  # why there", "Client");
  await expect.element(menu).toHaveAccessibleName("Actions for Client");
  const { top } = menu.element().getBoundingClientRect();
  await clickOn("from shared import Client", "shared");
  await expect.element(menu).toHaveAccessibleName("Actions for shared");
  expect(menu.element().getBoundingClientRect().top).toBeLessThan(top);
  await expect.element(items.first()).toHaveFocus();
});

test("another right-click on the same name keeps a menu open", async () => {
  await open("a.py");
  for (const _ of [1, 2]) {
    await clickOn("first = Client  # why there", "Client");
    await settle();
    await expect.element(menu).toBeVisible();
  }
});

test("the menu works by keyboard, and stands below its name", async () => {
  const host = await open("a.py");
  await clickOn("first = Client  # why there", "first");
  await expect.element(items.first()).toHaveFocus();
  const name = page.getByText("first = Client  # why there").element();
  const under = name.getBoundingClientRect().bottom;
  const { top, left } = menu.element().getBoundingClientRect();
  expect(top).toBeGreaterThanOrEqual(under - 2);
  expect(top).toBeLessThan(under + 12);
  expect(left).toBeLessThan(name.getBoundingClientRect().left + 60);
  for (const [key, at] of [
    ["{ArrowDown}", 1],
    ["{End}", 2],
    ["{ArrowDown}", 0],
    ["{ArrowUp}", 2],
    ["{Home}", 0],
    ["f", 1],
  ] as const) {
    await userEvent.keyboard(key);
    await expect.element(items.nth(at)).toHaveFocus();
  }
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => asked(host, "usages.find")).toHaveLength(1);
  await expect.element(menu).not.toBeInTheDocument();
});

test.each(["{Enter}", " "])(
  "a signature picked with the key %j stays",
  async (key) => {
    await open("a.py", {
      "navigation.hover": () => ({ ok: true, value: "class Client" }),
    });
    await clickOn("first = Client  # why there", "Client");
    await userEvent.keyboard(`{End}${key}`);
    await expect.element(tip).toHaveTextContent("class Client");
    await settle();
    await expect.element(tip).toBeVisible();
    await expect.element(source).toHaveFocus();
  },
);

async function clickInEmptySidebar() {
  const trees = document.querySelector(".sidebar-trees") as HTMLElement;
  const position = { x: 100, y: trees.clientHeight - 20 };
  await userEvent.click(trees, { position });
}

const line20 = "line_20 = 20";

test.each<[string, () => unknown]>([
  ["Escape", () => userEvent.keyboard("{Escape}")],
  ["Tab", () => userEvent.keyboard("{Tab}")],
  ["a click elsewhere in the source", () => clickOn(line20, "line_20", {})],
  ["a click on what takes no focus", clickInEmptySidebar],
  ["a scroll", () => scroller().scrollBy({ top: 40 })],
  ["another size of the window", () => page.viewport(1000, 700)],
  ["the window losing the focus", () => dispatchEvent(new FocusEvent("blur"))],
  [
    "the shortcut of an action",
    () => userEvent.keyboard("{ControlOrMeta>}i{/ControlOrMeta}"),
  ],
])("%s closes the menu, and the source has the focus", async (_, close) => {
  await open("b.py");
  await clickOn("line_5 = 5", "line_5");
  await expect.element(menu).toBeVisible();
  await close();
  await expect.element(menu).not.toBeInTheDocument();
  await expect.element(source).toHaveFocus();
});

test("a click on another control closes the menu, and has the focus", async () => {
  await open("b.py");
  await clickOn("line_5 = 5", "line_5");
  await expect.element(menu).toBeVisible();
  await row("a.py").click();
  await expect.element(menu).not.toBeInTheDocument();
  await expect.element(shownTab).toHaveAccessibleName("a.py");
  await expect
    .poll(() => document.activeElement?.closest("[role=tree]"))
    .not.toBeNull();
});

test("the cursor is on the name once the menu is closed", async () => {
  await open("b.py");
  await clickOn("line_9 = 9", "line_9", {});
  await clickOn("line_5 = 5", "line_5");
  await userEvent.keyboard("{Escape}");
  await expect.poll(cursorLine).toBe("line_5 = 5");
  expect(getSelection()?.isCollapsed).toBe(true);
});

test("a tab that closes closes its menu", async () => {
  await open("b.py");
  await row("a.py").dblClick();
  await clickOn("first = Client  # why there", "Client");
  await expect.element(menu).toBeVisible();
  await userEvent.keyboard("{ControlOrMeta>}w{/ControlOrMeta}");
  await expect.element(tab("a.py")).not.toBeInTheDocument();
  await expect.element(menu).not.toBeInTheDocument();
  await expect.element(shownTab).toHaveAccessibleName("b.py");
});

test("a file that is deleted closes its menu", async () => {
  const files = disk();
  const host = await open("a.py", {}, files);
  await clickOn("first = Client  # why there", "Client");
  await expect.element(menu).toBeVisible();
  delete files["a.py"];
  tellChanged(host, "a.py");
  await expect.element(page.getByText(/^This file was deleted/)).toBeVisible();
  await expect.element(menu).not.toBeInTheDocument();
});

test("a change of the text closes the menu, whose name can be gone", async () => {
  const files = disk();
  const host = await open("b.py", {}, files);
  await clickOn("line_5 = 5", "line_5");
  await expect.element(menu).toBeVisible();
  files["b.py"] = fileOf(lines(1, 4), lines(6, 200));
  tellChanged(host, "b.py");
  await expect.element(menu).not.toBeInTheDocument();
  await expect
    .element(page.getByText("line_5 = 5", { exact: true }))
    .not.toBeInTheDocument();
  await expect.element(source).toHaveFocus();
  files["b.py"] = fileOf(lines(1, 200));
  tellChanged(host, "b.py");
  await expect
    .element(page.getByText("line_5 = 5", { exact: true }))
    .toBeVisible();
  await settle();
  await expect.element(menu).not.toBeInTheDocument();
});

test("the menu stays when the file is read again unchanged", async () => {
  const host = await open("b.py");
  await clickOn("line_5 = 5", "line_5");
  await expect.element(menu).toBeVisible();
  const reads = asked(host, "files.read").length;
  tellChanged(host, "b.py");
  await expect
    .poll(() => asked(host, "files.read").length)
    .toBeGreaterThan(reads);
  await settle();
  await expect.element(menu).toBeVisible();
});

test.each([
  ["the first name of a line", "line_5 = 5"],
  ["the lowest line in sight", "lowest"],
])(
  "the menu stays in a small window, clear of its name, at %s",
  async (_, where) => {
    await open("b.py");
    await page.viewport(420, 300);
    await scrollToLine(5);
    const inSight = [...document.querySelectorAll(".cm-line")].filter(
      (line) => line.getBoundingClientRect().bottom < innerHeight - 30,
    );
    const line =
      where === "lowest" ? (inSight.at(-1)?.textContent as string) : where;
    await clickOn(line, line.split(" ")[0] as string);
    await expect.element(menu).toBeVisible();
    const { left, top, right, bottom } = menu.element().getBoundingClientRect();
    expect(left).toBeGreaterThanOrEqual(0);
    expect(top).toBeGreaterThanOrEqual(0);
    expect(right).toBeLessThanOrEqual(innerWidth);
    expect(bottom).toBeLessThanOrEqual(innerHeight);
    const name = page.getByText(line, { exact: true }).element();
    const clicked = name.getBoundingClientRect();
    expect(top >= clicked.bottom - 2 || bottom <= clicked.top + 2).toBe(true);
  },
);

test("an action that can't be done says why, as its shortcut does", async () => {
  const message = "No language server knows this kind of file.";
  const error: HostError = { category: "unavailable", message };
  await open("d.txt", {
    "navigation.declaration": () => ({ ok: false, error }),
    "navigation.hover": () => ({ ok: false, error }),
  });
  await clickOn("Plain words", "words");
  await item("Go to declaration").click();
  await expect.element(page.getByText(message)).toBeVisible();
  await clickOn("Plain words", "words");
  await item("Show signature").click();
  await expect.element(tip).toHaveTextContent(message);
});

test("a repository that isn't trusted is offered to be trusted", async () => {
  const untrusted = { ...shared, trusted: false };
  const message = "Rust runs only in a repository that you trust.";
  await open("c.rs", {
    "workspace.list": () =>
      workspaceList([{ ...services, repositories: [untrusted] }]),
    "navigation.declaration": () => ({
      ok: false,
      error: { category: "unavailable", message },
    }),
  });
  await clickOn("use crate::client;", "client");
  await item("Go to declaration").click();
  const alert = page.getByRole("alert").filter({ hasText: message });
  await expect.element(alert).toBeVisible();
  await expect.element(button("Trust shared").last()).toBeVisible();
});

test("several declarations are listed where the menu was", async () => {
  const at = (line: number): Found => ({
    place: { ...first, line },
    installedCopy: null,
    problem: null,
  });
  await open("a.py", {
    "navigation.declaration": () => ({ ok: true, value: [at(5), at(6)] }),
  });
  await clickOn("first = Client  # why there", "Client");
  await item("Go to declaration").click();
  await expect.element(menu).toHaveAccessibleName("Declarations of Client");
  await expect.element(items.first()).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(menu).not.toBeInTheDocument();
  await expect.element(source).toHaveFocus();
});

test.each(["light", "dark"])("the menu can be read in %s", async (scheme) => {
  showIn(scheme);
  await open("a.py");
  await clickOn("first = Client  # why there", "Client");
  await item("Find usages").hover();
  const texts = textsInSight();
  expect(texts.map(({ text }) => text)).toEqual(expect.arrayContaining(names));
  for (const { text, contrast } of texts) {
    expect(contrast, text).toBeGreaterThanOrEqual(4.5);
  }
});
