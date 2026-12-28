import { expect, onTestFinished, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { Build, BuildEnd, ServerStatus } from "../../host/contract.ts";
import { ManageWorkspaces } from "../../ui/manage.tsx";
import {
  missingSvcLive,
  recorded,
  recordedHost,
  services,
  shared,
} from "../support/recorded-host.ts";
import { edgeOf, forceColors, isNeutral, showIn } from "../support/contrast.ts";
import { colorOf, edgeColors } from "../support/pixels.ts";
import { show } from "../support/show.ts";
import {
  button,
  row,
  showApp,
  showFiles,
  tab,
} from "../support/shown-files.tsx";

const FOCUSABLE = "a[href], button, input, [tabindex], [contenteditable=true]";

/** What Tab can reach: all of the page, or of the question that is open. */
function reachable(): Element[] {
  const from = document.querySelector("dialog:modal") ?? document.body;
  return [...from.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (each) => each.tabIndex >= 0 && each.checkVisibility(),
  );
}

const FIELD = "input:not([type=checkbox])";

const hasOutline = (element: Element) => {
  const { outlineStyle, outlineWidth } = getComputedStyle(element);
  return outlineStyle !== "none" && Number.parseFloat(outlineWidth) > 0;
};

const WRITTEN_IN = `${FIELD}, [contenteditable=true]`;

/**
 * By an outline of its own, of its active row or of what it says instead of its
 * contents, by the line over a page, or by the caret in a text.
 */
function isFocusVisible(element: Element): boolean {
  const active = element.getAttribute("aria-activedescendant");
  const said = element.matches(".row-list")
    ? element.closest(".side-panel")?.querySelector("[role=status]")
    : element.querySelector(".no-source, .unread .problem");
  const shown = active ? document.getElementById(active) : said;
  const { borderTopWidth } = getComputedStyle(element, "::before");
  const isPageMarked = element.matches(".markdown") && borderTopWidth === "2px";
  return (
    isPageMarked ||
    hasOutline(element) ||
    (shown ? hasOutline(shown) : false) ||
    element.matches(WRITTEN_IN)
  );
}

/**
 * Each stop of Tab, until it comes back to one of them. Where text is written,
 * the caret alone shows the focus, except in a contrast theme.
 */
async function walk(): Promise<Element[]> {
  const isContrast = matchMedia("(forced-colors: active)").matches;
  const stops: Element[] = [];
  for (;;) {
    await userEvent.tab();
    const stop = document.activeElement as Element;
    if (stops.includes(stop)) return stops;
    if (stop === document.body) continue;
    const html = stop.outerHTML.slice(0, 200);
    expect.soft(isFocusVisible(stop), html).toBe(true);
    if (stop.matches(WRITTEN_IN) && !isContrast) {
      expect.soft(hasOutline(stop), html).toBe(false);
    }
    stops.push(stop);
  }
}

const failed: ServerStatus = {
  repository: shared.id,
  language: "python",
  state: "failed",
  problem: {
    message: "ty ended.",
    command: null,
    said: null,
    asksProgram: true,
  },
};

const finished = {
  kind: "finished",
  code: 0,
  problems: [
    {
      code: "move-race",
      message: "Two actions race.",
      place: { path: "b.py", line: 0, column: 0 },
    },
  ],
  hasModel: true,
  whyUnplaced: null,
} satisfies BuildEnd;

const built: Build = { path: shared.path, startedAt: 0, end: finished };

const press = (keys: string) => userEvent.keyboard(keys);

async function openAll() {
  const host = await showFiles({ "src/a.py": "one = 1\n", "b.py": "two\n" });
  await row("src").click();
  await row("a.py").dblClick();
  await row("b.py").click();
  await expect.element(page.getByRole("textbox")).toBeVisible();
  await button("Find usages").click();
  host.tell("servers.changed", [failed]);
  await expect.element(button("Restart")).toBeVisible();
}

async function openSource() {
  const host = await showFiles({ "b.py": "two\n" });
  await row("b.py").click();
  await expect.element(page.getByRole("textbox")).toBeVisible();
  return host;
}

async function openPage() {
  const wide = "word ".repeat(80);
  const text = `One[^1]\n\n    ${wide}\n\n| a |\n|---|\n| \`${wide}\` |\n\n[^1]: note`;
  await showFiles({ "a.md": text });
  await row("a.md").click();
  await expect.element(button("Footnote 1")).toBeVisible();
}

async function openBuild(build: Build) {
  const host = await openSource();
  host.tell("build.changed", build);
  await press("{ControlOrMeta>}j{/ControlOrMeta}");
  await expect
    .element(page.getByRole("complementary", { name: "Model of shared" }))
    .toBeVisible();
}

function openManage() {
  show(<ManageWorkspaces host={recordedHost(recorded)} />);
  return expect
    .element(page.getByRole("heading", { name: services.name }))
    .toBeVisible();
}

test.each<[string, () => Promise<unknown>]>([
  ["nothing open", () => showFiles({})],
  ["all of the main window open", openAll],
  ["the page of a Markdown file open", openPage],
  [
    "a file closed again",
    async () => {
      await openAll();
      tab("b.py").element().focus();
      await press("{Delete}");
      await expect.element(tab("b.py")).not.toBeInTheDocument();
    },
  ],
  [
    "the find panel open",
    async () => {
      await openSource();
      await press("{ControlOrMeta>}f{/ControlOrMeta}");
      await expect
        .element(page.getByRole("textbox", { name: "Find" }))
        .toHaveFocus();
    },
  ],
  [
    "a file without text",
    async () => {
      await showFiles({ "a.bin": { kind: "not-text" } });
      await row("a.bin").click();
      await expect.element(page.getByText(/isn.t text/)).toBeVisible();
    },
  ],
  [
    "a file that can't be read",
    async () => {
      const error = { category: "internal", message: "It is locked." } as const;
      await showFiles(
        { "a.py": "" },
        {
          "files.read": () => ({ ok: false, error }),
        },
      );
      await row("a.py").click();
      await expect.element(button("Try again")).toBeVisible();
    },
  ],
  ["the problems of a model open", () => openBuild(built)],
  ["a build under way", () => openBuild({ ...built, end: null })],
  [
    "a missing folder marked",
    async () => {
      await showFiles({});
      await expect
        .element(
          button(
            "svc-live is missing: locate it or remove it from the workspace",
          ),
        )
        .toBeVisible();
    },
  ],
  [
    "the palette open",
    async () => {
      await showFiles({});
      await button("Show all commands").click();
    },
  ],
  [
    "the file search open",
    async () => {
      await showFiles({});
      await press("{ControlOrMeta>}p{/ControlOrMeta}");
      await expect.element(page.getByRole("combobox")).toHaveFocus();
    },
  ],
  ["Manage Workspaces", openManage],
  [
    "Manage Workspaces open at a missing folder",
    async () => {
      window.location.hash = missingSvcLive.id;
      onTestFinished(() => {
        window.location.hash = "";
      });
      await openManage();
      await expect.element(button("Locate svc-live")).toBeVisible();
    },
  ],
  [
    "a workspace renamed",
    async () => {
      await openManage();
      await button("Rename").click();
    },
  ],
  [
    "a question open",
    async () => {
      await openManage();
      await button("Remove workspace").click();
    },
  ],
])("Tab shows where it is and gets everywhere, with %s", async (_, open) => {
  await open();
  (document.activeElement as HTMLElement).blur();
  const stops = await walk();
  const missed = reachable().filter((each) => !stops.includes(each));
  expect(missed.map(({ outerHTML }) => outerHTML.slice(0, 200))).toEqual([]);
  expect(stops).not.toEqual([]);
});

const long = "It went wrong. ".repeat(400);
const failedAtLength: Build = {
  ...built,
  end: { kind: "failed", message: long, command: null },
};

/** Places whose text is too long for them, which the browser has Tab stop on. */
test.each<[string, () => Promise<unknown>, string]>([
  ["a build failed", () => openBuild(failedAtLength), ".side-said"],
  [
    "the chosen problem",
    () => {
      const problems = [{ code: "move-race", message: long, place: null }];
      return openBuild({ ...built, end: { ...finished, problems } });
    },
    ".chosen-problem",
  ],
])("Tab shows that it is on a long text: %s", async (_, open, place) => {
  await open();
  const isLong = () => {
    const { scrollHeight, clientHeight } = document.querySelector(
      place,
    ) as Element;
    return scrollHeight > clientHeight;
  };
  await expect.poll(isLong).toBe(true);
  const stops = await walk();
  expect(stops.some((stop) => stop.matches(place))).toBe(true);
});

test("the arrows show where they are in the open switcher", async () => {
  await showFiles({});
  const switcher = button(`Workspace: ${services.name}`);
  switcher.element().focus();
  await press("{Enter}");
  const items = page.getByRole("menu").element().querySelectorAll("button");
  expect(items.length).toBeGreaterThan(1);
  for (const item of items) {
    await expect.element(item).toHaveFocus();
    expect.soft(hasOutline(item), item.outerHTML.slice(0, 200)).toBe(true);
    await press("{ArrowDown}");
  }
  expect(document.activeElement).toBe(items[0]);
});

/** All that has a frame of its own, but for what a search has found. */
const framed = () =>
  [...document.querySelectorAll("body *:not(.cm-searchMatch)")]
    .filter(hasOutline)
    .map(({ outerHTML }) => outerHTML.slice(0, 200));

const switcher = button(`Workspace: ${services.name}`);
const palette = button("Show all commands");

/** With the lower of two files open, its row is told from the one the keys are on. */
async function expectArrowsToShow(above: string, open: string) {
  await row(open).click();
  await press("{ArrowUp}");
  const fillOf = (name: string) =>
    getComputedStyle(row(name).element()).backgroundColor;
  const isRinged = (name: string) => hasOutline(row(name).element());
  expect.soft([above, open].map(isRinged)).toEqual([true, false]);
  expect.soft(fillOf(above)).not.toBe(fillOf(open));
  const mark = await edgeOf(row(above).element());
  expect.soft(isNeutral(mark.color), mark.color).toBe(true);
  expect.soft(mark.contrast, "a row").toBeGreaterThanOrEqual(3);
  const openFill = fillOf(open);
  await press("{ArrowDown}");
  expect.soft([above, open].map(isRinged)).toEqual([false, true]);
  expect.soft(fillOf(open)).toBe(openFill);
}

test.each(["light", "dark"])(
  "F24 shows the focus quietly, in %s",
  async (scheme) => {
    showIn(scheme);
    await showFiles({ "a.py": "one\n", "b.py": "two\n" });
    await row("a.py").dblClick();
    expect.soft(framed(), "a row clicked").toEqual([]);
    await row("b.py").dblClick();
    await page.getByText("two").click();
    await expect.element(page.getByRole("textbox")).toHaveFocus();
    expect.soft(framed(), "the source clicked").toEqual([]);
    await switcher.hover();
    const editor = document.querySelector(".cm-editor") as HTMLElement;
    const ground = colorOf(getComputedStyle(editor).backgroundColor);
    expect
      .soft([...(await edgeColors(editor, 1))], "the edge of the source")
      .toEqual([ground]);

    await press("{ControlOrMeta>}f{/ControlOrMeta}");
    const field = page.getByRole("textbox", { name: "Find" });
    await field.click();
    expect.soft(framed(), "a field clicked").toEqual([]);
    const border = await edgeOf(field.element());
    expect.soft(isNeutral(border.color), border.color).toBe(true);
    expect.soft(border.contrast, "a field").toBeGreaterThanOrEqual(3);

    await tab("a.py").click();
    expect.soft(framed(), "a tab clicked").toEqual([]);
    await switcher.click();
    await expect.element(page.getByRole("menu")).toBeVisible();
    expect.soft(framed(), "a button clicked, and its menu").toEqual([]);
    await switcher.click();
    await expect.element(switcher).toHaveFocus();
    expect.soft(framed(), "a menu closed by the mouse").toEqual([]);

    await press("{Shift>}{Tab}{/Shift}{Tab}");
    await expect.element(switcher).toHaveFocus();
    expect(framed()).toHaveLength(1);
    const ring = await edgeOf(switcher.element());
    expect.soft(isNeutral(ring.color), ring.color).toBe(true);
    expect.soft(ring.contrast, "a button").toBeGreaterThanOrEqual(3);

    await expectArrowsToShow("a.py", "b.py");
  },
);

const outside = () => {
  const box = document.querySelector("dialog:modal") as HTMLElement;
  return userEvent.click(box, { position: { x: 5, y: -20 }, force: true });
};

test.each<[string, () => Promise<unknown>, () => Promise<unknown>]>([
  ["a picker closed beside it", () => palette.click(), outside],
  [
    "a command picked",
    () => palette.click(),
    () => page.getByRole("option", { name: /sidebar/ }).click(),
  ],
  [
    "a menu's command picked",
    () => switcher.click(),
    () => page.getByRole("menuitemradio", { checked: true }).click(),
  ],
  [
    "a picker opened by its keys and closed by the mouse",
    async () => {
      await palette.click();
      await outside();
      await press("{ControlOrMeta>}p{/ControlOrMeta}");
      await expect.element(page.getByRole("combobox")).toHaveFocus();
    },
    outside,
  ],
])("no ring shows after %s, until a key is pressed", async (_, open, close) => {
  await showFiles({});
  await open();
  await close();
  const given = document.activeElement as HTMLElement;
  expect(given.tagName).toBe("BUTTON");
  expect(framed()).toEqual([]);
  // Alone these are for the system, such as to go to another app and back.
  await press("{Meta}{Control}{Alt}{Shift}{CapsLock}");
  expect(framed()).toEqual([]);
  await press("{Shift>}{Tab}{/Shift}{Tab}");
  expect(document.activeElement).toBe(given);
  expect(framed()).toHaveLength(1);
});

test.each([
  ["a picker", palette],
  ["a menu", switcher],
])("the ring is back after %s closed by a key", async (_, opener) => {
  await showFiles({});
  await opener.click();
  expect(framed()).toEqual([]);
  await press("{Escape}");
  await expect.element(opener).toHaveFocus();
  expect(framed()).toHaveLength(1);
});

test("what the app gives the focus to by itself has no ring", async () => {
  await openManage();
  const heading = page.getByRole("heading", { name: services.name });
  await button("Rename").click();
  await press("{Escape}");
  await expect.element(button("Rename")).toHaveFocus();
  expect(framed()).toHaveLength(1);
  for (const each of [heading, page.getByRole("main")]) {
    (each.element() as HTMLElement).focus();
    await expect.element(each).toHaveFocus();
    expect(framed()).toEqual([]);
  }
});

test("focus that neither a key nor the pointer moved has a ring at first", async () => {
  showApp({});
  await expect.element(switcher).toBeVisible();
  switcher.element().focus();
  expect(framed()).toHaveLength(1);
});

test("the last input counts also when the page keeps it to itself", async () => {
  await showFiles({});
  const keep = (event: Event) => event.stopPropagation();
  const kept = ["keydown", "pointerdown"];
  for (const each of kept) document.addEventListener(each, keep, true);
  onTestFinished(() => {
    for (const each of kept) document.removeEventListener(each, keep, true);
  });
  await press("{Escape}");
  await palette.click();
  await outside();
  await expect.element(palette).toHaveFocus();
  expect(framed()).toEqual([]);
  await press("{Shift>}{Tab}{/Shift}{Tab}");
  await expect.element(palette).toHaveFocus();
  expect(framed()).toHaveLength(1);
});

const focusedField = () => {
  const field = document.activeElement as Element;
  expect(field.matches(FIELD)).toBe(true);
  return field;
};

test("the field of a new name has a quiet border", async () => {
  await openManage();
  const heading = page.getByRole("heading", { name: services.name });
  await button("Rename").click();
  await expect.element(heading).not.toBeInTheDocument();
  const border = await edgeOf(focusedField());
  expect(isNeutral(border.color), border.color).toBe(true);
  expect(border.contrast).toBeGreaterThanOrEqual(3);
});

test.each<[string, () => Promise<unknown>]>([
  [
    "a new name",
    async () => {
      await openManage();
      await button("Rename").click();
    },
  ],
  [
    "a picker",
    async () => {
      await showFiles({});
      await palette.click();
    },
  ],
])("the field of %s has an outline in a contrast theme", async (_, open) => {
  await forceColors();
  await open();
  expect(hasOutline(focusedField())).toBe(true);
});

async function openNameMenu() {
  await showFiles({ "a.py": "name = 1\n" });
  await row("a.py").dblClick();
  await page
    .getByText("name = 1")
    .click({ button: "right", position: { x: 15, y: 10 } });
}

test("a name's menu used by the mouse shows no ring, and the arrows show one", async () => {
  await openNameMenu();
  const items = page.getByRole("menuitem");
  await expect.element(items.first()).toHaveFocus();
  expect(framed()).toEqual([]);
  await press("{ArrowDown}");
  expect(hasOutline(items.nth(1).element())).toBe(true);
  expect(framed()).toHaveLength(1);
  await items.first().click();
  await expect.element(items).not.toBeInTheDocument();
  expect(framed()).toEqual([]);
});

const opened: [string, () => Promise<unknown>][] = [
  ["the main window", openAll],
  ["Manage Workspaces", openManage],
  [
    "a question",
    async () => {
      await openManage();
      await button("Remove workspace").click();
    },
  ],
  [
    "a menu",
    async () => {
      await showFiles({});
      await switcher.click();
    },
  ],
  ["the menu of a name", openNameMenu],
];

test.each(
  opened.flatMap(([name, open]) =>
    ["light", "dark"].map((scheme) => [name, scheme, open] as const),
  ),
)(
  "each ring stands out from its ground in %s, in %s",
  async (_, scheme, open) => {
    showIn(scheme);
    await open();
    const isMenu = document.querySelector(":popover-open") !== null;
    const seen = new Set<Element>();
    for (;;) {
      await press(isMenu ? "{ArrowDown}" : "{Tab}");
      const stop = document.activeElement as Element;
      if (seen.has(stop)) break;
      seen.add(stop);
      for (const ringed of document.querySelectorAll("body *")) {
        if (!hasOutline(ringed)) continue;
        const { color, contrast } = await edgeOf(ringed);
        expect.soft(getComputedStyle(ringed).outlineWidth).toBe("2px");
        const at = `${color} ${ringed.outerHTML.slice(0, 200)}`;
        expect.soft(isNeutral(color), at).toBe(true);
        expect.soft(contrast, at).toBeGreaterThanOrEqual(3);
      }
    }
    expect(seen.size).toBeGreaterThan(1);
  },
);

test("the focus shows in the few colors of a contrast theme", async () => {
  await forceColors();
  await openAll();
  expect(matchMedia("(forced-colors: active)").matches).toBe(true);
  (document.activeElement as HTMLElement).blur();
  await walk();
  await palette.click();
  const chosen = page.getByRole("option", { selected: true });
  await expect.element(chosen).toBeVisible();
  expect(hasOutline(chosen.element())).toBe(true);
});
