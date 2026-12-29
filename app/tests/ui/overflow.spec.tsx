import { beforeEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import type {
  BuildEnd,
  HostError,
  Params,
  Repository,
} from "../../host/contract.ts";
import { ManageWorkspaces } from "../../ui/manage.tsx";
import {
  type LiveAnswers,
  missingSvcLive,
  type RecordedHost,
  recorded,
  recordedHost,
  services,
  shared,
} from "../support/recorded-host.ts";
import { show } from "../support/show.ts";
import {
  button,
  type Disk,
  row,
  showFiles,
  tab,
} from "../support/shown-files.tsx";
import { fileOf, lines, scroller } from "../support/source.ts";
import { workspaceList } from "../support/workspace-list.ts";

const USUAL = [1280, 800] as const;
/** The app sets no smallest size. Here, all but the sidebar is a sliver. */
const SMALLEST = [320, 300] as const;

beforeEach(() => page.viewport(...USUAL));

const press = (keys: string) => userEvent.keyboard(keys);

/** What a swipe can move sideways, by its class, and by how far. */
function movable(): Record<string, number> {
  const moved = [...document.querySelectorAll("*")]
    .filter(isSwiped)
    .map((element) => [nameOf(element), rangeOf(element)] as const)
    .filter(([, range]) => range > 0);
  return Object.fromEntries(moved);
}

const movableBut = (...cutOff: string[]) =>
  Object.keys(movable()).filter((name) => !cutOff.includes(name));

/** The page itself is, unlike what is cut off with `overflow: hidden`. */
const isSwiped = (element: Element) =>
  element === document.documentElement ||
  ["auto", "scroll"].includes(getComputedStyle(element).overflowX);

const nameOf = ({ classList, localName }: Element) =>
  classList.item(0) ?? localName;

/** Also of less than a pixel, which `scrollWidth` rounds away. */
function rangeOf(element: Element): number {
  const { scrollLeft } = element;
  element.scrollLeft = -1e6;
  const first = element.scrollLeft;
  element.scrollLeft = 1e6;
  const last = element.scrollLeft;
  element.scrollLeft = scrollLeft;
  return last - first;
}

/** Swipes over the source as far as it goes, and says where it is then. */
async function swipe(): Promise<number> {
  const { promise, resolve } = Promise.withResolvers<unknown>();
  scroller().addEventListener("wheel", resolve, { once: true });
  await userEvent.wheel(scroller(), { delta: { x: 5000 } });
  await promise;
  await new Promise(requestAnimationFrame);
  await new Promise(requestAnimationFrame);
  return scroller().scrollLeft;
}

const lineOf = (text: string) => page.getByText(text, { exact: true });

/** Where a line's text ends in the window, up to a pixel past what is scrolled. */
function endOf(text: string): number {
  const range = document.createRange();
  range.selectNodeContents(lineOf(text).element());
  return range.getBoundingClientRect().right;
}

test("F28 stays in place sideways", async () => {
  const longest = "word ".repeat(80);
  await showFiles({ "notes.txt": fileOf([longest], lines(1, 99)) });
  expect(movable()).toEqual({});
  await row("notes.txt").click();
  await expect.element(lineOf(longest)).toBeInTheDocument();
  const edge = Math.ceil(endOf(longest));

  for (const width of [edge + 1, edge]) {
    await page.viewport(width, 800);
    expect(await swipe()).toBe(0);
    expect(movable()).toEqual({});
  }
  await page.viewport(edge - 2, 800);
  expect(Object.keys(movable())).toEqual(["cm-scroller"]);
  await page.viewport(...USUAL);
  expect(await swipe()).toBeGreaterThan(0);
  expect(endOf(longest)).toBeLessThanOrEqual(1281);
  expect(endOf(longest)).toBeGreaterThan(1278);
  expect(Object.keys(movable())).toEqual(["cm-scroller"]);
});

test.each([USUAL, SMALLEST])(
  "of a page, only code, tables, HTML and front matter move, at %i x %i px",
  async (...size) => {
    await page.viewport(...size);
    const word = "word".repeat(80);
    const text = [
      `# ${word}`,
      `${word} \`${word}\` [${word}](${word}) ![${word}](x)`,
      `> - [x] ${word}`,
      `> [!note] ${word}\n> ${word}`,
      `<p>${word}</p>`,
      `\`\`\`\n${word}\n\`\`\``,
      `|${" a |".repeat(80)}\n|${"---|".repeat(80)}`,
      `One[^1]\n\n[^1]: ${word}`,
    ];
    await showFiles({ "a.md": `---\na: ${word}\n---\n${text.join("\n\n")}` });
    await row("a.md").click();
    const shown = page.getByRole("document", { name: "Page of a.md" });
    await expect.element(shown).toHaveAttribute("aria-busy", "false");
    await button("Sidebar").click();
    expect(Object.keys(movable()).sort()).toEqual([
      "code",
      "front-matter",
      "raw",
      "table",
    ]);
  },
);

/** The width of a text in the font of an element. */
function widthOf(text: string, element: Element): number {
  const probe = document.createElement("span");
  probe.textContent = text;
  probe.style.whiteSpace = "pre";
  element.append(probe);
  const { width } = probe.getBoundingClientRect();
  probe.remove();
  return width;
}

test.each([
  ["1", "9. a"],
  ["99", "98. a\n1. b"],
  ["100", "99. a\n1. b"],
  ["12345", "12345. a"],
  ["999999999", "999999999. a"],
])("the number %s of a list is all in sight", async (number, text) => {
  await showFiles({ "a.md": text });
  await row("a.md").click();
  const lists = page.getByRole("document").getByRole("list");
  await expect.element(lists).toBeVisible();
  const list = lists.element();
  const room = Number.parseFloat(getComputedStyle(list).paddingLeft);
  expect(room).toBeGreaterThanOrEqual(widthOf(`${number}. `, list));
});

test("the number of a footnote is all in sight", async () => {
  const text = Array.from(
    { length: 1000 },
    (_, at) => `[^${at}]\n\n[^${at}]: a`,
  ).join("\n\n");
  await showFiles({ "a.md": text });
  await row("a.md").click();
  const notes = page.getByRole("region", { name: "Footnotes" });
  await expect.element(notes).toBeInTheDocument();
  const list = notes.getByRole("list").element();
  const room = Number.parseFloat(getComputedStyle(list).paddingLeft);
  expect(room).toBeGreaterThanOrEqual(widthOf("1000. ", list));
});

test.each([
  ["quotes", "> ".repeat(16), "blockquote"],
  ["lists", "- ".repeat(16), "ul"],
  ["both", "> - ".repeat(8), "blockquote"],
])(
  "what is nested deep in %s moves by itself, and can be read",
  async (_, marks, outer) => {
    await page.viewport(...SMALLEST);
    const nested = `${marks}word word word`;
    await showFiles({
      "a.md": `${nested}\n\nplain\n\n[^1]\n\n[^1]: ${nested}`,
    });
    await row("a.md").click();
    await button("Sidebar").click();
    await expect.element(page.getByText("plain")).toBeVisible();
    expect(Object.keys(movable()).sort()).toEqual([outer, "ol"].sort());
    for (const text of page.getByText("word word word").elements()) {
      expect(text.getBoundingClientRect().width).toBeGreaterThan(100);
    }
  },
);

const TO_LINE_END = navigator.platform.startsWith("Mac")
  ? "{Meta>}{ArrowRight}{/Meta}"
  : "{End}";

test("the cursor at the end of a line that is cut off comes into sight", async () => {
  const long = "word ".repeat(80);
  await showFiles({ "notes.txt": fileOf([long], lines(1, 99)) });
  await row("notes.txt").click();
  await lineOf(long).click({ position: { x: 5, y: 10 }, scroll: "none" });
  await press(TO_LINE_END);
  await expect.poll(() => endOf(long)).toBeLessThanOrEqual(1281);
  expect(scroller().scrollLeft).toBeGreaterThan(0);
});

describe.each([512, 427, 320])("in a window %i px wide", (width) => {
  const marks = () => [...document.querySelectorAll(".server-state")];
  const leftOf = (element: Element) => element.getBoundingClientRect().left;

  beforeEach(async () => {
    const host = await showFiles({ "a.py": "" });
    await row("a.py").click();
    const { path, id: repository } = shared;
    const [state, builtAt] = ["built-outside", 0] as const;
    host.tell("model.changed", { path, state, builtAt });
    const why = { message: "It ended.", command: null };
    const problem = { ...why, asksProgram: false, said: null };
    host.tell("servers.changed", [
      { repository, language: "python", state: "ready", problem: null },
      { repository, language: "rust", state: "failed", problem },
    ]);
    await page.getByRole("button", { name: /^Rust failed/ }).click();
    await page.viewport(width, 800);
    expect(marks()).toHaveLength(3);
  });

  test("the corner's marks leave the switcher free, and show their icons", () => {
    const switcher = page.getByRole("button", { name: /^Workspace/ }).element();
    const { right } = switcher.getBoundingClientRect();
    expect(Math.min(...marks().map(leftOf))).toBeGreaterThanOrEqual(right);
    for (const mark of marks()) {
      const icon = mark.querySelector("svg") as SVGElement;
      const { left, right } = icon.getBoundingClientRect();
      expect(left).toBeGreaterThanOrEqual(leftOf(mark));
      expect(right).toBeLessThanOrEqual(width);
    }
  });

  test("the servers' marks can be read with the sidebar hidden", async () => {
    await button("Sidebar").click();
    for (const text of ["Python ready", "Rust failed in shared"]) {
      const shown = lineOf(text).last();
      await expect.element(shown).toBeInViewport({ ratio: 1 });
      const { scrollWidth, clientWidth } = shown.element();
      expect(scrollWidth).toBe(clientWidth);
    }
    expect(Math.min(...marks().map(leftOf))).toBeGreaterThanOrEqual(0);
  });
});

const LONG = "reports-of-every-quarter".repeat(8);
const FOLDERS = "a_long_folder_name/".repeat(6);
const SENTENCE = `${LONG} can't be read. `.repeat(3);
const whyNot = { message: SENTENCE, command: `uv sync --project ${LONG}` };

const both: Repository = { ...shared, languages: ["python", "rust"] };
const copy: Repository = {
  ...shared,
  id: "6f0f2f0e-55a5-4c0e-9a55-0f7e35a1c006",
  name: LONG,
  path: `/code/${LONG}`,
  shownPath: `~/code/${LONG}`,
};
const missing = { ...missingSvcLive, name: `${LONG}-live` };
const repositories = [both, copy, missing];
const filled = { ...services, name: LONG, repositories };

const disk: Disk = {
  "client.py": fileOf([LONG.repeat(2)], lines(1, 200)),
  [`${FOLDERS}${LONG}.py`]: "",
  "one/same.py": "",
  "two/same.py": "",
};

const upTo = <T,>(count: number, each: (index: number) => T) =>
  Array.from({ length: count }, (_, index) => each(index));
const placeAt = (line: number, repository = shared.id) => ({
  repository,
  path: `${FOLDERS}${LONG}${line}.py`,
  line,
  column: 0,
});

const full: Partial<LiveAnswers> = {
  "workspace.list": () => workspaceList([filled]),
  "links.list": () => ({
    ok: true,
    value: {
      found: [copy, missing].map(({ id }) => ({ from: shared.id, to: id })),
      problems: [{ repository: shared.id, ...whyNot }],
    },
  }),
  "libraries.list": () => ({
    ok: true,
    value: {
      found: upTo(60, (at) => ({
        name: `${LONG}-${at}`,
        version: `1.${at}+${LONG}`,
        direct: at < 30,
        standard: false,
        root: "/code/shared/.venv",
        files: [`${LONG}/__init__.py`],
        localPath: at < 5 ? `/${FOLDERS}${LONG}-${at}` : null,
      })),
      problems: [{ ...whyNot, asksTrust: true, cargoMessage: SENTENCE }],
    },
  }),
  "navigation.hover": () => ({ ok: true, value: `def ${LONG}() -> None` }),
  "navigation.declaration": () => ({
    ok: true,
    value: upTo(30, (line) => ({
      place: placeAt(line),
      installedCopy: placeAt(line),
      problem: SENTENCE,
    })),
  }),
  "usages.find": () => ({
    ok: true,
    value: {
      searching: [shared.id],
      problems: [{ repository: shared.id, ...whyNot }],
      omitsUses: true,
    },
  }),
};

/** What the page asked for last, once it has. */
async function asked<N extends "usages.find" | "names.search">(
  host: RecordedHost,
  name: N,
): Promise<Params<N>> {
  const last = () => host.asked.findLast(([each]) => each === name)?.[1];
  await expect.poll(last).toBeDefined();
  return last() as Params<N>;
}

const tellBuilt = (host: RecordedHost, end: BuildEnd) =>
  host.tell("build.changed", { path: shared.path, startedAt: 0, end });

const nameInSource = { position: { x: 20, y: 10 }, scroll: "none" } as const;

const fills: Record<string, (host: RecordedHost) => Promise<unknown>> = {
  "the usages": async (host) => {
    await lineOf("line_3 = 3").click(nameInSource);
    await press("{Shift>}{F12}{/Shift}");
    const { search } = await asked(host, "usages.find");
    host.tell("usages.found", {
      search,
      usages: upTo(200, (at) => ({
        place: { ...placeAt(at % 9), line: at },
        line: `${LONG} = ${LONG}`,
        name: { from: 0, to: 9 },
        match: "name",
      })),
    });
    host.tell("usages.finished", {
      search,
      repository: shared.id,
      problem: whyNot,
      omitted: 12,
    });
    await expect.element(page.getByRole("option").first()).toBeVisible();
  },
  "the problems of a build": async (host) => {
    tellBuilt(host, {
      kind: "finished",
      code: 0,
      problems: upTo(200, (line) => ({
        code: `outcome-unhandled-${LONG}`,
        message: SENTENCE.repeat(9),
        place: { path: `${FOLDERS}${LONG}.py`, line, column: 0 },
      })),
      hasModel: true,
      whyUnplaced: SENTENCE,
    });
    await press("{ControlOrMeta>}j{/ControlOrMeta}");
    await page.getByRole("option").first().click();
    await expect
      .element(page.getByRole("region", { name: "The chosen problem" }))
      .toBeVisible();
  },
  "a build that failed": async (host) => {
    tellBuilt(host, { kind: "failed", ...whyNot });
    await press("{ControlOrMeta>}j{/ControlOrMeta}");
    await expect
      .element(page.getByRole("complementary").getByRole("alert"))
      .toBeVisible();
  },
  "the problems of the servers": async (host) => {
    host.tell(
      "servers.changed",
      both.languages.map((language) => ({
        repository: shared.id,
        language,
        state: "failed",
        problem: {
          ...whyNot,
          asksProgram: true,
          said: { by: "It", text: `${LONG}\n`.repeat(20) },
        },
      })),
    );
    await expect
      .element(page.getByRole("region", { name: "Language server problems" }))
      .toBeVisible();
  },
  "the declarations to choose from": async () => {
    await lineOf("line_3 = 3").click(nameInSource);
    await press("{F12}");
    await expect.element(page.getByRole("menuitem").first()).toBeVisible();
  },
  "find in file": async () => {
    await lineOf("line_3 = 3").click(nameInSource);
    await press("{ControlOrMeta>}f{/ControlOrMeta}");
    await expect.element(page.getByLabelText("Find")).toBeVisible();
  },
  "the search for a file": async (host) => {
    await press("{ControlOrMeta>}p{/ControlOrMeta}");
    const { search } = await asked(host, "names.search");
    host.tell("names.found", {
      search,
      results: upTo(50, (at) => ({
        place: placeAt(at, at % 2 ? shared.id : copy.id),
        symbol: null,
      })),
      more: 9000,
      isCut: false,
      waiting: [],
      problems: [{ repository: shared.id, ...whyNot, asksTrust: true }],
    });
    await expect.element(page.getByRole("option").first()).toBeVisible();
  },
  "the commands": async () => {
    await press("{ControlOrMeta>}{Shift>}p{/Shift}{/ControlOrMeta}");
    await expect.element(page.getByRole("option").first()).toBeVisible();
  },
  "the workspaces": async () => {
    await button(`Workspace: ${LONG}`).click();
    await expect.element(page.getByRole("menuitem").first()).toBeVisible();
  },
};

/** They close with another size of the window. */
const overNames: Record<string, () => Promise<unknown>> = {
  "the actions of a name": async () => {
    await lineOf(LONG.repeat(2)).click({ ...nameInSource, button: "right" });
    await expect.element(page.getByRole("menuitem").first()).toBeVisible();
  },
  "a signature": async () => {
    await lineOf("line_3 = 3").hover(nameInSource);
    await expect.element(page.getByRole("tooltip")).toBeVisible();
  },
};

async function showAllFilled(): Promise<RecordedHost> {
  const host = await showFiles(disk, full);
  for (const folder of ["one", "two"]) {
    await row(folder).click();
    await row("same.py").dblClick();
    await row(folder).click();
  }
  await row("client.py").dblClick();
  await expect.element(lineOf("line_3 = 3")).toBeVisible();
  const status = { repository: shared.id, language: "python" } as const;
  host.tell("servers.changed", [{ ...status, state: "ready", problem: null }]);
  await page
    .getByRole("button", { name: /Libraries/ })
    .first()
    .click();
  const libraries = page.getByRole("tree", { name: "Libraries of shared" });
  await expect.element(libraries).toBeInTheDocument();
  expect(document.querySelectorAll(".outside-library")).toHaveLength(5);
  await expect
    .element(tab("client.py"))
    .toHaveAttribute("aria-selected", "true");
  return host;
}

describe("only what is cut off can be swiped sideways", () => {
  test.each(Object.entries(fills))("with %s", async (_, fill) => {
    const host = await showAllFilled();
    await fill(host);
    expect(movableBut("cm-scroller")).toEqual([]);
    await page.viewport(...SMALLEST);
    expect(movableBut("cm-scroller", "tabs", "main")).toEqual([]);
  });

  test.each(Object.entries(overNames))("with %s", async (_, open) => {
    await showAllFilled();
    await open();
    expect(movableBut("cm-scroller")).toEqual([]);
    await page.viewport(...SMALLEST);
    await button("Sidebar").click();
    await open();
    expect(movableBut("cm-scroller", "tabs", "main")).toEqual([]);
  });

  test("in Manage Workspaces", async () => {
    const error: HostError = { category: "unavailable", message: SENTENCE };
    const found = upTo(40, (at) => ({
      ...filled,
      id: `6f0f2f0e-55a5-4c0e-9a55-${String(at).padStart(12, "0")}`,
    }));
    const host = recordedHost({
      ...recorded,
      "workspace.list": () => workspaceList(found, [error]),
      "workspace.add": () => ({ ok: false, error }),
    });
    show(<ManageWorkspaces host={host} />);
    await button("Choose a folder to add").click();
    await expect.element(page.getByRole("alert").last()).toBeVisible();
    for (const open of ["Rename", "New workspace", "Remove workspace"]) {
      await button(open).click();
      for (const [width, height] of [[820, 540], SMALLEST] as const) {
        await page.viewport(width, height);
        expect(movable()).toEqual({});
      }
      await page.viewport(820, 540);
      await press("{Escape}");
    }
  });
});
