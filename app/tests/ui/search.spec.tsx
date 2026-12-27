import { beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import {
  MOST_NAMES,
  type NamedPlace,
  type Params,
  type Payload,
  type Repository,
  type ServerStatus,
} from "../../host/contract.ts";
import { showIn, textsInSight } from "../support/contrast.ts";
import { breakOff } from "../support/failing-host.ts";
import {
  type LiveAnswers,
  missingSvcLive,
  type RecordedHost,
  recorded,
  services,
  shared,
  tools,
} from "../support/recorded-host.ts";
import {
  button,
  type Disk,
  row,
  showApp,
  showFiles,
  shownTab,
  tab,
} from "../support/shown-files.tsx";
import {
  clickInPlace,
  cursorLine,
  fileOf,
  focusSource,
  lines,
  scroller,
  scrollToLine,
} from "../support/source.ts";
import { switchable, workspaceList } from "../support/workspace-list.ts";

const base: Repository = {
  ...shared,
  id: "6f0f2f0e-55a5-4c0e-9a55-0f7e35a1c007",
  name: "base",
  path: "/code/base",
  languages: ["rust"],
};
const filled = { ...services, repositories: [shared, base] };

beforeEach(() => page.viewport(1280, 800));

const disk = (): Disk => ({
  "client.py": fileOf(lines(1, 200)),
  "report.py": fileOf(lines(1, 200)),
});

const field = page.getByRole("combobox");
const list = page.getByRole("listbox");
const options = list.getByRole("option");
const picker = page.getByRole("dialog");
const status = picker.getByRole("status");
const alert = picker.getByRole("alert");
const source = page.getByRole("textbox", { name: /^Source of/ });

const FILES = "{ControlOrMeta>}p{/ControlOrMeta}";
const SYMBOLS = "{ControlOrMeta>}t{/ControlOrMeta}";
const press = (keys: string) => userEvent.keyboard(keys);

type Search = Params<"names.search">;
const askedFor = <T,>(host: RecordedHost, name: string) =>
  host.asked.filter(([asked]) => asked === name).map(([, asked]) => asked as T);
const searches = (host: RecordedHost) => askedFor<Search>(host, "names.search");
const queries = (host: RecordedHost) => searches(host).map((s) => s.query);
/** Both times that a query is asked, whatever was asked before its letters. */
const askedTwice = (host: RecordedHost, query: string) =>
  expect.poll(() => queries(host).slice(-2)).toEqual([query, query]);
const cancelled = (host: RecordedHost) =>
  askedFor<{ search: string }>(host, "names.cancel").map((s) => s.search);

/** Waits until the newest search is for this, and gives it. */
async function searched(host: RecordedHost, query: string): Promise<string> {
  await expect.poll(() => queries(host).at(-1)).toBe(query);
  return (searches(host).at(-1) as Search).search;
}

const file = (path: string, { id } = shared): NamedPlace => ({
  place: { repository: id, path, line: 0, column: 0 },
  symbol: null,
});
const symbol = (
  name: string,
  line: number,
  more: Partial<NonNullable<NamedPlace["symbol"]>> = {},
): NamedPlace => ({
  place: { ...file("report.py").place, line: line - 1, column: 6 },
  symbol: { name, kind: "class", container: null, ...more },
});

type Told = Payload<"names.found">;

/** The desktop part tells first where it looks, and then what it found. */
function tell(host: RecordedHost, search: string, told: Partial<Told>): void {
  host.tell("names.found", {
    search,
    results: [],
    more: 0,
    isCut: false,
    waiting: [],
    problems: [],
    ...told,
  });
}
const begins = (host: RecordedHost, search: string, ...names: Repository[]) =>
  tell(host, search, { waiting: names.map(({ id }) => id) });

const inTwo: Partial<LiveAnswers> = {
  "workspace.list": () => workspaceList([filled]),
};

/** Opens the picker with a query typed and asked for. */
async function search(
  query: string,
  { keys = FILES, answers = inTwo }: SearchOptions = {},
) {
  const host = await showFiles(disk(), answers);
  await press(keys);
  await userEvent.fill(field, query);
  return { host, search: await searched(host, query) };
}
interface SearchOptions {
  keys?: string;
  answers?: Partial<LiveAnswers>;
}

/** One whose workspace can lose a repository meanwhile. */
async function searchUntilRemoved() {
  let list = [filled];
  const started = await search("a", {
    answers: { "workspace.list": () => workspaceList(list) },
  });
  const removeBase = () => {
    list = [{ ...filled, repositories: [shared] }];
    started.host.tell("workspace.changed", {
      dropped: [base.id],
      located: [],
    });
  };
  return { ...started, removeBase };
}

const optionLabels = () =>
  options.elements().map((each) => each.getAttribute("aria-label"));
const activeOption = () => {
  const id = field.element().getAttribute("aria-activedescendant");
  const active = document.getElementById(id ?? "");
  if (active) expect(active.getAttribute("aria-selected")).toBe("true");
  return active?.getAttribute("aria-label");
};

test("a search by name opens a file, and Back returns", async () => {
  const host = await showFiles(disk(), inTwo);
  await row("report.py").click();
  await clickInPlace("line_3 = 3");
  await press(FILES);
  await expect.element(field).toHaveFocus();
  await expect.element(field).toHaveAccessibleName("Search files");
  const first = await searched(host, "");
  await userEvent.fill(field, "client");
  const next = await searched(host, "client");
  expect(searches(host).at(-1)).toEqual({
    search: next,
    workspace: filled.id,
    what: "files",
    query: "client",
  });
  expect(cancelled(host)).toEqual([first]);
  begins(host, next, shared, base);
  await expect
    .element(status)
    .toHaveTextContent("Still searching shared and base…");
  tell(host, next, {
    results: [file("client.py"), file("in/client.rs", base)],
  });
  await expect.element(status).toHaveTextContent("2 files.");
  expect(optionLabels()).toEqual([
    "client.py, shared, client.py",
    "client.rs, base, in/client.rs",
  ]);
  expect(activeOption()).toBe("client.py, shared, client.py");
  await press("{Enter}");
  await expect.element(picker).not.toBeInTheDocument();
  await expect.element(shownTab).toHaveAccessibleName("client.py");
  await expect.element(source).toHaveFocus();
  await expect.poll(() => cancelled(host)).toEqual([first, next]);
  await button("Back").click();
  await expect.element(shownTab).toHaveAccessibleName("report.py");
  focusSource();
  await expect.poll(cursorLine).toBe("line_3 = 3");
});

test("a search by name shows a name that isn't UTF-8 with escapes", async () => {
  const { host, search: asked } = await search("xe9");
  tell(host, asked, { results: [file("d\udcff/bad-\udce9.py")] });
  await expect
    .poll(optionLabels)
    .toEqual(["bad-\\xE9.py, shared, d\\xFF/bad-\\xE9.py"]);
  expect(options.element().textContent).toBe(
    "bad-\\xE9.pyshared" + "d\\xFF/bad-\\xE9.py",
  );
  await press("{Enter}");
  await expect.element(shownTab).toHaveAccessibleName(/^bad-\\xE9\.py/);
});

test("a search by name leaves the place in an open file that it goes to", async () => {
  const host = await showFiles(disk(), inTwo);
  await row("client.py").dblClick();
  await clickInPlace("line_4 = 4");
  await row("report.py").click();
  await press(FILES);
  const results = [file("report.py"), file("client.py")];
  tell(host, await searched(host, ""), { results });
  await options.nth(1).click();
  await expect.element(shownTab).toHaveAccessibleName("client.py");
  await expect.poll(cursorLine).toBe("line_4 = 4");
});

test.each([
  ["kept", "dblClick"],
  ["passing", "click"],
] as const)(
  "a search by name shows the file of a %s tab as it was left, and so do back and forward",
  async (_, open) => {
    const host = await showFiles(disk(), inTwo);
    const goToClient = async () => {
      const before = searches(host).length;
      await press(FILES);
      await expect.poll(() => searches(host).length).toBe(before + 1);
      tell(host, await searched(host, ""), { results: [file("client.py")] });
      await options.click();
      await expect.element(source).toHaveFocus();
    };
    const expectShown = async (path: string, scrollTop: number) => {
      await expect.element(shownTab).toHaveAccessibleName(path);
      await expect.poll(() => scroller().scrollTop).toBe(scrollTop);
    };
    await row("report.py").dblClick();
    await clickInPlace("line_4 = 4");
    await scrollToLine(80);
    const report = scroller().scrollTop;
    await row("client.py")[open]();
    await clickInPlace("line_4 = 4");
    await scrollToLine(120);
    const client = scroller().scrollTop;

    await goToClient();
    await expectShown("client.py", client);
    await tab("report.py").click();
    await expectShown("report.py", report);
    await goToClient();
    await expectShown("client.py", client);
    await button("Back").click();
    await expectShown("report.py", report);
    await button("Forward").click();
    await expectShown("client.py", client);
    await scrollToLine(1);
    focusSource();
    await expect.poll(cursorLine).toBe("line_4 = 4");
  },
);

test("a search by name goes to a symbol, and tells it from its namesakes", async () => {
  const { host, search: asked } = await search("Client", { keys: SYMBOLS });
  expect(searches(host)).toMatchObject([{ what: "symbols", query: "Client" }]);
  tell(host, asked, {
    results: [
      symbol("Client", 7),
      symbol("Client", 9, { kind: "method", container: "Box" }),
    ],
  });
  await expect.element(status).toHaveTextContent("2 symbols.");
  expect(optionLabels()).toEqual([
    "Client, class, shared, report.py line 7",
    "Client, method in Box, shared, report.py line 9",
  ]);
  await expect
    .element(options.nth(1))
    .toHaveTextContent("Clientmethod in Boxsharedreport.py:9");
  await press("{ArrowDown}{Enter}");
  await expect.element(shownTab).toHaveAccessibleName("report.py");
  await expect.poll(cursorLine).toBe("line_9 = 9");
});

test("a search by name goes to a symbol at the top of the file that is shown", async () => {
  const host = await showFiles(disk(), inTwo);
  await row("report.py").click();
  await clickInPlace("line_4 = 4");
  await scrollToLine(120);
  await press(SYMBOLS);
  await userEvent.fill(field, "A");
  tell(host, await searched(host, "A"), { results: [symbol("A", 1)] });
  await options.click();
  await expect.poll(cursorLine).toBe("line_1 = 1");
  await expect.poll(() => scroller().scrollTop).toBe(0);
});

test("a search by name asks for no symbols before there is a letter", async () => {
  const host = await showFiles(disk(), inTwo);
  await press(SYMBOLS);
  await expect.element(field).toHaveAccessibleName("Search symbols");
  const hint = "Type a part of a symbol's name.";
  await expect.element(status).toHaveTextContent(hint);
  await userEvent.fill(field, "A");
  tell(host, await searched(host, "A"), { results: [symbol("A", 1)] });
  await expect.element(options).toBeVisible();
  await userEvent.fill(field, "  ");
  await expect.element(status).toHaveTextContent(hint);
  await expect.element(options).not.toBeInTheDocument();
  expect(queries(host)).toEqual(["A"]);
  expect(cancelled(host)).toHaveLength(1);
});

test("a search by name waits for a pause in the typing", async () => {
  const host = await showFiles(disk(), inTwo);
  await press(FILES);
  const first = await searched(host, "");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => void vi.useRealTimers());
  await press("abc");
  await expect.element(field).toHaveValue("abc");
  vi.advanceTimersByTime(99);
  expect(queries(host)).toEqual([""]);
  vi.advanceTimersByTime(1);
  expect(queries(host)).toEqual(["", "abc"]);
  expect(cancelled(host)).toEqual([first]);
});

test("a search by name keeps the results of before until there are new ones", async () => {
  const { host, search: before } = await search("cli");
  tell(host, before, { results: [file("client.py")] });
  await expect.element(options).toHaveLength(1);
  await userEvent.fill(field, "clip");
  const next = await searched(host, "clip");
  begins(host, next, shared, base);
  await expect
    .element(status)
    .toHaveTextContent("Still searching shared and base…");
  expect(optionLabels()).toHaveLength(1);
  tell(host, before, { results: [file("late.py"), file("later.py")] });
  tell(host, next, { waiting: [base.id] });
  await expect.element(status).toHaveTextContent("Still searching base…");
  expect(optionLabels()).toEqual(["client.py, shared, client.py"]);
  tell(host, next, {});
  await expect.element(status).toHaveTextContent("No files found.");
  await expect.element(options).not.toBeInTheDocument();
});

test("a search by name for what was searched before is a new one", async () => {
  const { host, search: first } = await search("a");
  tell(host, first, {});
  await expect.element(status).toHaveTextContent("No files found.");
  const searching = "Still searching shared and base…";
  for (const query of ["ab", "a"]) {
    await userEvent.fill(field, query);
    begins(host, await searched(host, query), shared, base);
    await expect.element(status).toHaveTextContent(searching);
  }
});

test("a search by name counts what isn't listed", async () => {
  const { host, search: asked } = await search("a");
  const results = Array.from({ length: MOST_NAMES }, (_, at) =>
    file(`a${at}.py`),
  );
  tell(host, asked, { results, more: 1_134 });
  await expect
    .element(status)
    .toHaveTextContent(
      "The best 100 of 1,234 files. Type more of the name to see others.",
    );
});

test.each<[string, Partial<Told>, string]>([
  [
    "with others beyond the best",
    { results: [symbol("Report", 1)], more: 1_233 },
    "The best 1 of more than 1,234 symbols. Type more of the name to see others.",
  ],
  [
    "with all that are left listed",
    { results: [symbol("Report", 1), symbol("Reports", 5)] },
    "More than 2 symbols. Type more of the name to see others.",
  ],
  [
    "with none left",
    {},
    "No symbols found. Type more of the name to see others.",
  ],
  [
    "while another repository is searched",
    { results: [symbol("Report", 1)], waiting: [base.id] },
    "More than 1 symbol. Type more of the name to see others. Still searching base…",
  ],
])(
  "a search by name of which a server left symbols out says so %s",
  async (_, told, said) => {
    const { host, search: asked } = await search("rep", { keys: SYMBOLS });
    tell(host, asked, { ...told, isCut: true });
    await expect.element(status).toHaveTextContent(said);
  },
);

const some = (...names: string[]) => names.map((name) => file(name));

/** The results of the query before are still shown. */
async function enterAnother(betweenQueries = async () => {}, stillMissed = 20) {
  const { host, search: before } = await search("rep");
  const names = Array.from({ length: 50 }, (_, at) => `rep${at}`);
  const missed = Array.from({ length: 20 }, (_, at) => ({
    repository: base.id,
    message: `Problem ${at}.`,
    command: null,
    asksTrust: true,
  }));
  tell(host, before, { results: some(...names), problems: missed });
  await expect.element(options).toHaveLength(50);
  await betweenQueries();
  await userEvent.fill(field, "cli");
  await press("{Enter}");
  const next = await searched(host, "cli");
  tell(host, next, {
    waiting: [shared.id, base.id],
    problems: missed.slice(0, stillMissed),
  });
  await expect
    .element(status)
    .toHaveTextContent("Still searching shared and base…");
  return { host, search: next };
}

const inPicker = (selector: string) =>
  picker.element().querySelector(selector) as Element;

const scrollOf = (selector: string) => {
  const { promise, resolve } = Promise.withResolvers<unknown>();
  inPicker(selector).addEventListener("scroll", resolve, { once: true });
  return promise;
};

const scroll = (selector: string, top = 40) => {
  const scrolled = scrollOf(selector);
  inPicker(selector).scrollTop = top;
  return scrolled;
};

const turnWheel = (selector: string) => () =>
  userEvent.wheel(inPicker(selector), { delta: { y: 40 } });

/** As a scrollbar gets it, which the browser of the tests doesn't draw. */
const pressOn = (selector: string) => async () =>
  inPicker(selector).dispatchEvent(
    new PointerEvent("pointerdown", { bubbles: true }),
  );

describe("Enter before the results are there", () => {
  test("opens the first one as soon as there is one", async () => {
    const { host, search: asked } = await enterAnother();
    tell(host, asked, { waiting: [base.id] });
    await expect.element(status).toHaveTextContent("Still searching base…");
    expect(optionLabels()).toHaveLength(50);
    tell(host, asked, { results: some("client.py"), waiting: [base.id] });
    await expect.element(picker).not.toBeInTheDocument();
    await expect.element(shownTab).toHaveAccessibleName("client.py");
  });

  test.each<[string, () => Promise<unknown>, string]>([
    ["another letter", () => press("x"), "clix"],
    ["an arrow", () => press("{ArrowDown}"), "cli"],
    ["scrolling the results", turnWheel(".picker-list"), "cli"],
    ["scrolling what is missed", turnWheel("footer"), "cli"],
    ["a press on the results", pressOn(".picker-list"), "cli"],
    ["a press on what is missed", pressOn("footer"), "cli"],
    [
      "a click on Trust",
      () => picker.getByRole("button", { name: "Trust base" }).first().click(),
      "cli",
    ],
  ])("is taken back by %s", async (_, takeBack, query) => {
    const { host } = await enterAnother();
    await takeBack();
    tell(host, await searched(host, query), { results: some("client.py") });
    await expect.element(status).toHaveTextContent("1 file.");
    await expect.element(picker).toBeVisible();
  });

  test("does nothing if nothing is found, then or later", async () => {
    const { host, search: asked, removeBase } = await searchUntilRemoved();
    await press("{Enter}");
    tell(host, asked, {});
    await expect.element(status).toHaveTextContent("No files found.");
    removeBase();
    await askedTwice(host, "a");
    tell(host, await searched(host, "a"), { results: some("client.py") });
    await expect.element(status).toHaveTextContent("1 file.");
    await expect.element(picker).toBeVisible();
  });
});

test.each([".picker-list", "footer"])(
  "Enter before the results are there opens the first one though the browser moves %s",
  async (selector) => {
    let moved: Promise<unknown> | undefined;
    const { host, search: asked } = await enterAnother(async () => {
      await scroll(selector, 10_000);
      moved = scrollOf(selector);
    }, 0);
    await moved;
    tell(host, asked, { results: some("client.py") });
    await expect.element(shownTab).toHaveAccessibleName("client.py");
    await expect.element(picker).not.toBeInTheDocument();
  },
);

test("Enter that is still held from opening the picker opens nothing", async () => {
  const { host, search: asked } = await search("cli");
  const hold = () =>
    field.element().dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        repeat: true,
        bubbles: true,
      }),
    );
  hold();
  tell(host, asked, { results: some("client.py") });
  await expect.element(status).toHaveTextContent("1 file.");
  hold();
  await expect.element(picker).toBeVisible();
});

async function findTwo() {
  const { host, search: asked } = await search("a");
  tell(host, asked, { results: some("a1", "a2") });
  await expect.element(options).toHaveLength(2);
}

test("the reader's place in the list moves by the arrows, between the first and the last", async () => {
  await findTwo();
  const goes = async (keys: string, name: string) => {
    await press(keys);
    expect(activeOption()).toBe(`${name}, shared, ${name}`);
  };
  await goes("{ArrowDown}", "a2");
  await goes("{ArrowDown}", "a2");
  await goes("{Shift>}{Control>}{ArrowUp}{/Control}{/Shift}", "a2");
  await goes("{ArrowUp}", "a1");
  await goes("{ArrowUp}", "a1");
  await goes("{ArrowLeft}", "a1");
});

test("the reader's place in the list is kept while other results come, and is new for a new query", async () => {
  const { host, search: asked } = await search("a");
  const names = Array.from({ length: 50 }, (_, at) => `a${at + 10}`);
  tell(host, asked, { results: some(...names), waiting: [base.id] });
  await expect.element(options).toHaveLength(50);
  for (let at = 0; at < 30; at += 1) await press("{ArrowDown}");
  const topOfActive = () =>
    list
      .getByRole("option", { selected: true })
      .element()
      .getBoundingClientRect().top;
  const before = topOfActive();
  tell(host, asked, { results: some("a1", "a2", ...names) });
  await expect.element(options).toHaveLength(52);
  expect(activeOption()).toBe("a40, shared, a40");
  expect(topOfActive()).toBe(before);
  tell(host, asked, { results: some("a1") });
  await expect.element(options).toHaveLength(2);
  expect(activeOption()).toBe("a40, shared, a40");

  await userEvent.fill(field, "a4");
  tell(host, await searched(host, "a4"), { results: some("a4", "a40") });
  await expect.poll(activeOption).toBe("a4, shared, a4");
});

/** The arrows reach it, and then two better ones are all that is listed. */
async function reachUnlisted(reached: NamedPlace) {
  const { host, search: asked, removeBase } = await searchUntilRemoved();
  const [first, second] = some("a1", "a2") as [NamedPlace, NamedPlace];
  tell(host, asked, { results: [first, reached], waiting: [base.id] });
  await expect.element(options).toHaveLength(2);
  await press("{ArrowDown}");
  tell(host, asked, { results: [first, second] });
  await expect.element(options).toHaveLength(3);
  expect(activeOption()).toMatch(reached.place.path);
  return removeBase;
}

describe("the place in the list of a reader who uses no arrows", () => {
  const rows = (start: number, end: number) =>
    some(...Array.from({ length: end - start }, (_, at) => `a${start + at}`));

  async function findFifty() {
    const { host, search: asked } = await search("a");
    tell(host, asked, { results: rows(50, 100), waiting: [base.id] });
    await expect.element(options).toHaveLength(50);
    return { host, search: asked };
  }

  test("is at the best row before any scrolling", async () => {
    const { host, search: asked } = await findFifty();
    tell(host, asked, { results: rows(40, 100) });
    await expect.element(options).toHaveLength(60);
    expect(list.element().scrollTop).toBe(0);
    expect(activeOption()).toBe("a40, shared, a40");
  });

  test("stays at the rows that a scrolling reached", async () => {
    const { host, search: asked } = await findFifty();
    await scroll(".picker-list");
    const row = options.filter({ hasText: "a55" }).element();
    const { top } = row.getBoundingClientRect();
    tell(host, asked, { results: rows(40, 100) });
    await expect.element(options).toHaveLength(60);
    await expect.poll(() => row.getBoundingClientRect().top).toBe(top);
  });

  test("is new for another query", async () => {
    const { host } = await findFifty();
    await scroll(".picker-list");
    await userEvent.fill(field, "ab");
    tell(host, await searched(host, "ab"), { results: rows(50, 90) });
    await expect.element(options).toHaveLength(40);
    expect(list.element().scrollTop).toBe(0);
  });

  test("leaves the focus in the field where the list is pressed", async () => {
    await findFifty();
    await list.click({ position: { x: 3, y: 3 } });
    await expect.element(field).toHaveFocus();
  });
});

test("a row that the reader reached opens even if better ones took its place", async () => {
  await reachUnlisted(file("client.py"));
  await press("{Enter}");
  await expect.element(picker).not.toBeInTheDocument();
  await expect.element(shownTab).toHaveAccessibleName("client.py");
});

test("a row that the reader reached is gone once its repository is removed", async () => {
  const removeBase = await reachUnlisted(file("b.rs", base));
  removeBase();
  await expect.element(options).toHaveLength(2);
  expect(activeOption()).toBe("a1, shared, a1");
});

test("the reader's place in the list stays as it is while an input method composes a word", async () => {
  await findTwo();
  const compose = (key: string) =>
    field.element().dispatchEvent(
      new KeyboardEvent("keydown", {
        key,
        isComposing: true,
        bubbles: true,
      }),
    );
  compose("ArrowDown");
  compose("Enter");
  await press("{ArrowUp}");
  expect(activeOption()).toBe("a1, shared, a1");
});

test("a query pasted with a line break is one line", async () => {
  const { host } = await search("");
  const input = field.element() as HTMLInputElement;
  input.focus();
  document.execCommand("insertText", false, "cli\nent.py");
  expect(input.value).not.toContain("\n");
  await expect.poll(() => queries(host).at(-1)).toBe(input.value);
});

const opened = async (what: string) =>
  expect.element(field).toHaveAccessibleName(`Search ${what}`);

test("the picker opens and closes by its shortcut, and changes by the other", async () => {
  const host = await showFiles(disk(), inTwo);
  await press(FILES);
  await opened("files");
  await searched(host, "");
  await press(SYMBOLS);
  await opened("symbols");
  await expect.element(field).toHaveFocus();
  await expect.poll(() => cancelled(host)).toHaveLength(1);
  await press(SYMBOLS);
  await expect.element(picker).not.toBeInTheDocument();
  await press(FILES);
  await opened("files");
  await press(FILES);
  await expect.element(picker).not.toBeInTheDocument();
});

test("the picker opens by the buttons at the left, and closes by a click outside", async () => {
  await showFiles(disk(), inTwo);
  for (const what of ["files", "symbols"]) {
    await button(`Search ${what}`).click();
    await opened(what);
    await userEvent.click(document.documentElement, {
      position: { x: 1_000, y: 700 },
    });
    await expect.element(picker).not.toBeInTheDocument();
    await expect.element(button(`Search ${what}`)).toHaveFocus();
  }
});

test("the picker gives the focus back to where it was", async () => {
  await showFiles(disk(), inTwo);
  const comesBackTo = async (focused: Element | null) => {
    expect(focused).not.toBe(document.body);
    await press(FILES);
    await expect.element(field).toHaveFocus();
    await press(SYMBOLS);
    await opened("symbols");
    await press("{Escape}");
    await expect.element(picker).not.toBeInTheDocument();
    expect(document.activeElement).toBe(focused);
  };
  await comesBackTo(document.activeElement);
  await row("client.py").click();
  await comesBackTo(page.getByRole("tree").element());
  await clickInPlace("line_3 = 3");
  await comesBackTo(source.element());
  await press("{Home}{Shift>}{F12}{/Shift}");
  const usages = page.getByRole("listbox", { name: /^Usages of/ });
  await expect.element(usages).toHaveFocus();
  await comesBackTo(usages.element());
});

test("the picker gives the focus to the page if what had it is gone", async () => {
  const answers = switchable([filled, tools]);
  const host = await showFiles(disk(), answers);
  await press(FILES);
  await searched(host, "");
  await answers["workspace.switch"]({ workspace: tools.id });
  host.tell("workspace.changed", { dropped: [], located: [] });
  await expect.element(picker).not.toBeInTheDocument();
  await expect.element(page.getByRole("main")).toHaveFocus();
  expect(cancelled(host)).toHaveLength(1);
});

test("the picker says so if no workspace is open, or it has no folder", async () => {
  const answers = switchable([tools]);
  const list = answers["workspace.list"];
  const open = vi.fn(list);
  open.mockReturnValueOnce(workspaceList([tools], [], null));
  const host = showApp({
    ...answers,
    "workspace.list": open,
  });
  await expect.element(page.getByText("No workspace is open")).toBeVisible();
  await press(SYMBOLS);
  await expect
    .element(status)
    .toHaveTextContent("No workspace is open, so there is nothing to search.");
  await picker.getByRole("button", { name: "Manage workspaces…" }).click();
  await expect.element(picker).not.toBeInTheDocument();
  host.tell("workspace.changed", { dropped: [], located: [] });
  await expect.element(page.getByText("No file is open")).toBeVisible();
  await press(FILES);
  await expect
    .element(status)
    .toHaveTextContent(
      "The workspace has no folder, so there is nothing to search.",
    );
  await expect.element(options).not.toBeInTheDocument();
  expect(host.asked).toEqual([["workspace.manage", {}]]);
});

const untrusted = { message: "It isn't trusted.", command: null };
const problems = [
  {
    repository: shared.id,
    message: "No ty.",
    command: "uv sync",
    asksTrust: false,
  },
  { repository: base.id, ...untrusted, asksTrust: true },
];

test("what a search by name misses is named, with a button that trusts", async () => {
  let list = [filled];
  const { host, search: asked } = await search("a", {
    keys: SYMBOLS,
    answers: { "workspace.list": () => workspaceList(list) },
  });
  tell(host, asked, { results: [symbol("a", 1)], problems });
  const said = (name: string) => picker.getByRole("article", { name });
  await expect.element(said("shared")).toHaveTextContent("sharedNo ty.uv sync");
  await expect
    .element(said("shared").getByRole("button"))
    .not.toBeInTheDocument();
  const trust = said("base").getByRole("button", { name: "Trust base" });
  list = [{ ...filled, repositories: [shared, { ...base, trusted: true }] }];
  await trust.click();
  expect(askedFor(host, "workspace.trust")).toEqual([
    { repository: base.id, path: base.path },
  ]);
  await askedTwice(host, "a");
  tell(host, await searched(host, "a"), { results: [symbol("a", 1)] });
  await expect.element(trust).not.toBeInTheDocument();
  await expect.element(field).toHaveFocus();
});

test("what a search by name misses is told at once, beside the results of before", async () => {
  const { host, search: before } = await search("cli");
  tell(host, before, { results: some("client.py"), problems });
  await expect.element(alert).toHaveLength(2);
  await userEvent.fill(field, "clip");
  tell(host, await searched(host, "clip"), {
    waiting: [shared.id],
    problems: problems.slice(1),
  });
  await expect.element(alert).toHaveLength(1);
  await expect
    .element(picker.getByRole("button", { name: "Trust base" }))
    .toBeVisible();
  expect(optionLabels()).toEqual(["client.py, shared, client.py"]);
});

test("what a search by name misses still is if the trust is refused, which it says", async () => {
  const message = "The folder is another one.";
  const trust = vi.fn(recorded["workspace.trust"]);
  trust.mockReturnValueOnce({
    ok: false,
    error: { category: "not-found", message },
  });
  const { host, search: asked } = await search("a", {
    keys: SYMBOLS,
    answers: { ...inTwo, "workspace.trust": trust },
  });
  tell(host, asked, { problems });
  const button = picker.getByRole("button", { name: "Trust base" });
  await button.click();
  await expect.element(alert).toHaveLength(3);
  await expect.element(picker.getByText(message)).toBeVisible();
  expect(queries(host)).toEqual(["a"]);
  await button.click();
  await expect.element(alert).toHaveLength(2);
});

test("why a trust was refused names the repository, and goes with its problem", async () => {
  const message = "The folder is another one.";
  const { host, search: asked } = await search("a", {
    keys: SYMBOLS,
    answers: {
      ...inTwo,
      "workspace.trust": () => ({
        ok: false,
        error: { category: "not-found", message },
      }),
    },
  });
  tell(host, asked, { problems });
  await picker.getByRole("button", { name: "Trust base" }).click();
  const inBase = picker.getByRole("article", { name: "base" });
  await expect.element(inBase.getByText(message)).toBeVisible();
  await userEvent.fill(field, "ab");
  tell(host, await searched(host, "ab"), { problems: problems.slice(0, 1) });
  await expect.element(alert).toHaveLength(1);
  await expect.element(picker.getByText(message)).not.toBeInTheDocument();
});

test("what a search by name misses twice in a repository is said once", async () => {
  const { host, search: asked } = await search("a", { keys: SYMBOLS });
  const slow = { ...ended, repository: shared.id, asksTrust: false };
  tell(host, asked, {
    problems: [slow, slow, { ...slow, repository: base.id }],
  });
  await expect.element(alert).toHaveLength(2);
});

const ended = { message: "ty ended.", command: null };
const serverStatus = (
  state: ServerStatus["state"],
  message = ended.message,
): ServerStatus => ({
  repository: shared.id,
  language: "python",
  state,
  problem: { ...ended, message, asksProgram: false, said: null },
});
const missedPython = [{ ...ended, repository: shared.id, asksTrust: false }];
const restart = picker.getByRole("button", { name: "Restart" });

describe("a server that failed and is missed by a search by name", () => {
  test("is restarted from the picker, which then searches again", async () => {
    const { host, search: asked } = await search("a", { keys: SYMBOLS });
    host.tell("servers.changed", [
      { ...serverStatus("failed", "rust-analyzer ended."), language: "rust" },
      serverStatus("failed"),
    ]);
    tell(host, asked, { problems: missedPython });
    await restart.click();
    expect(askedFor(host, "servers.restart")).toEqual([
      { repository: shared.id, language: "python" },
    ]);
    await askedTwice(host, "a");
    host.tell("servers.changed", [
      { ...serverStatus("loading"), problem: null },
    ]);
    begins(host, await searched(host, "a"), shared);
    await expect.element(alert).not.toBeInTheDocument();
    await expect.element(field).toHaveFocus();
  });

  test("says so if the restart is refused", async () => {
    const message = "The folder is gone.";
    const { host, search: asked } = await search("a", {
      keys: SYMBOLS,
      answers: {
        ...inTwo,
        "servers.restart": () => ({
          ok: false,
          error: { category: "not-found", message },
        }),
      },
    });
    host.tell("servers.changed", [serverStatus("failed")]);
    tell(host, asked, { problems: missedPython });
    await restart.click();
    await expect.element(picker.getByText(message)).toBeVisible();
  });

  test.each<[string, ServerStatus]>([
    ["runs", serverStatus("ready")],
    ["failed for another reason", serverStatus("failed", "ty is gone.")],
    [
      "is another repository's",
      { ...serverStatus("failed"), repository: base.id },
    ],
  ])("has no Restart if it %s", async (_, shown) => {
    const { host, search: asked } = await search("a", { keys: SYMBOLS });
    host.tell("servers.changed", [shown]);
    tell(host, asked, { problems: missedPython });
    await expect.element(alert.first()).toHaveTextContent("ty ended.");
    await expect.element(restart).not.toBeInTheDocument();
  });
});

test("what a search by name misses can be searched again", async () => {
  const { host, search: asked } = await search("a");
  const again = picker.getByRole("button", { name: "Search again" });
  tell(host, asked, { problems, waiting: [base.id] });
  await expect.element(alert).toHaveLength(2);
  await expect.element(again).not.toBeInTheDocument();
  tell(host, asked, { problems });
  await again.click();
  await askedTwice(host, "a");
  tell(host, await searched(host, "a"), {});
  await expect.element(alert).not.toBeInTheDocument();
  await expect.element(again).not.toBeInTheDocument();
  await expect.element(field).toHaveFocus();
});

/** Gives the first search for "a" this answer, and any other the recorded one. */
function firstForA(
  answer: LiveAnswers["names.search"],
): LiveAnswers["names.search"] {
  let isFirst = true;
  return (asked) => {
    const isAnswered = isFirst && asked.query === "a";
    if (isAnswered) isFirst = false;
    return (isAnswered ? answer : recorded["names.search"])(asked);
  };
}

test.each<[string, LiveAnswers["names.search"], string]>([
  [
    "is refused",
    () => ({
      ok: false,
      error: { category: "unavailable", message: "Slow." },
    }),
    "Slow.",
  ],
  [
    "breaks off",
    breakOff,
    "The app gave no answer: Error: no answer. Try again; if it fails again, restart the app.",
  ],
])(
  "what a search by name misses is all if it %s",
  async (_, answer, message) => {
    const { host } = await search("a", {
      answers: { ...inTwo, "names.search": firstForA(answer) },
    });
    await expect.element(alert).toHaveTextContent(message);
    await expect.element(status).toHaveTextContent("");
    await picker.getByRole("button", { name: "Search again" }).click();
    await askedTwice(host, "a");
    begins(host, await searched(host, "a"), base);
    await expect.element(status).toHaveTextContent("Still searching base…");
    await expect.element(alert).not.toBeInTheDocument();
  },
);

test("a refusal that comes after a newer query was typed isn't told", async () => {
  const older =
    Promise.withResolvers<Awaited<ReturnType<LiveAnswers["names.search"]>>>();
  const { host } = await search("a", {
    answers: { ...inTwo, "names.search": firstForA(() => older.promise) },
  });
  await userEvent.fill(field, "ab");
  tell(host, await searched(host, "ab"), { results: [file("ab.py")] });
  await expect.element(options).toBeVisible();
  const error = { category: "unavailable" as const, message: "Slow." };
  older.resolve({ ok: false, error });
  await new Promise((resolve) => setTimeout(resolve, 100));
  await expect.element(alert).not.toBeInTheDocument();
  expect(optionLabels()).toEqual(["ab.py, shared, ab.py"]);
});

test("what a search by name misses isn't told of a repository that is removed by now", async () => {
  const { host, search: asked, removeBase } = await searchUntilRemoved();
  const told = {
    results: [file("a.py"), file("b.rs", base)],
    problems,
    waiting: [base.id],
  };
  tell(host, asked, told);
  await expect.element(options).toHaveLength(2);
  removeBase();
  await expect.element(options).toHaveLength(1);
  await expect.element(alert).toHaveLength(1);
  await expect.element(status).toHaveTextContent("1 file.");
});

test("repositories of the same name are told apart by their folders", async () => {
  const other = { ...shared, id: base.id, path: "/other/shared" };
  const both = { ...services, repositories: [shared, other] };
  const { host, search: asked } = await search("a", {
    answers: { "workspace.list": () => workspaceList([both]) },
  });
  tell(host, asked, { results: [file("in/a.py"), file("in/a.py", other)] });
  await expect.element(options).toHaveLength(2);
  expect(optionLabels()).toEqual([
    "a.py, /code/shared, in/a.py",
    "a.py, /other/shared, in/a.py",
  ]);
});

describe("the look of the picker", () => {
  const boxOf = (element: Element) => element.getBoundingClientRect();
  const long = "folder/".repeat(30);
  const found = {
    results: [
      symbol("Client", 7),
      {
        ...symbol("a".repeat(200), 7, { container: "Box" }),
        place: { ...file(`${long}a.py`).place },
      },
      symbol("Client", 9, { kind: "method", container: "Box" }),
    ],
    waiting: [missingSvcLive.id],
    problems: [
      {
        repository: shared.id,
        message: "No ty.",
        command: "uv sync",
        asksTrust: true,
      },
    ],
  };
  const inThree = {
    ...filled,
    repositories: [...filled.repositories, missingSvcLive],
  };
  const shownWith = async () => {
    const { host, search: asked } = await search("Client", {
      keys: SYMBOLS,
      answers: { "workspace.list": () => workspaceList([inThree]) },
    });
    tell(host, asked, found);
    await expect.element(options).toHaveLength(3);
  };

  test.each(["light", "dark"])("has readable text in %s", async (scheme) => {
    showIn(scheme);
    await shownWith();
    for (const { text, contrast } of textsInSight()) {
      expect(contrast, text).toBeGreaterThanOrEqual(4.5);
    }
  });

  test.each([
    [1280, 800],
    [820, 540],
    [360, 260],
  ])("fits a window of %i by %i", async (width, height) => {
    await page.viewport(width, height);
    await shownWith();
    const { left, right, top, bottom } = boxOf(picker.element());
    expect(left).toBeGreaterThanOrEqual(16);
    expect(left + right).toBe(width);
    expect(top).toBeGreaterThan(0);
    expect(bottom).toBeLessThan(height);
    for (const each of options.elements()) {
      expect(each.scrollWidth).toBe(each.clientWidth);
      const [name, repository, path] = [...each.children] as HTMLElement[];
      for (const part of [name, repository, path]) {
        expect((part as HTMLElement).clientWidth).toBeGreaterThan(20);
      }
    }
    expect(boxOf(list.element()).height).toBeGreaterThan(30);
  });
});
