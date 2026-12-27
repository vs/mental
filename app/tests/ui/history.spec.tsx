import { expect, onTestFinished, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import type {
  Found,
  HostError,
  Params,
  Place,
  Reply,
  Repository,
} from "../../host/contract.ts";
import { showIn, textsInSight } from "../support/contrast.ts";
import {
  type LiveAnswers,
  services,
  shared,
  tools,
} from "../support/recorded-host.ts";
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
import {
  ABOVE_FIRST_LINE,
  clickInPlace,
  cursorLine,
  fileOf,
  firstVisibleLine,
  focusSource,
  LINE_HEIGHT,
  lineOf,
  lines,
  scroller,
  scrollToLine,
  selection,
} from "../support/source.ts";
import { switchable, workspaceList } from "../support/workspace-list.ts";

type Answer = Reply<Found[]> | Promise<Reply<Found[]>>;

const core: Repository = {
  ...shared,
  id: "6f0f2f0e-55a5-4c0e-9a55-0f7e35a1c006",
  name: "core",
  path: "/code/core",
};
const goBack = button("Back");
const goForward = button("Forward");
const choices = page.getByRole("menu", { name: /^Declarations of/ });
const throughCopy = page.getByText("Through an installed copy");
const installed = button("Open the installed copy");
const alert = panel.getByRole("alert");

const placeIn = (path: string, line: number, column = 0): Place => ({
  repository: shared.id,
  path,
  line: line - 1,
  column,
});
const direct = (path: string, line: number): Found => ({
  place: placeIn(path, line),
  installedCopy: null,
  problem: null,
});
const found = (...value: Found[]): Reply<Found[]> => ({ ok: true, value });
const refused = (
  message: string,
  category: HostError["category"] = "unavailable",
): Reply<Found[]> => ({ ok: false, error: { category, message } });

const long = () => fileOf(lines(1, 400));
const fourFiles = (): Disk => ({
  "a.py": long(),
  "b.py": long(),
  "c.py": long(),
  "d.py": long(),
});

const twoWorkspaces = () =>
  switchable([
    { ...services, repositories: [shared] },
    { ...tools, repositories: [core] },
  ]);

/** Shows files whose names are declared as `answers` says, by file and line. */
async function showJumps(
  answers: Record<string, Answer>,
  disk: Disk = fourFiles(),
  others: Partial<LiveAnswers> = {},
) {
  const host = await showFiles(disk, {
    "navigation.declaration": ({ path, line }) =>
      answers[`${path}:${line + 1}`] ?? found(),
    ...others,
  });
  const jumpsAsked = () =>
    host.asked.filter(([name]) => name === "navigation.declaration");
  return { host, disk, jumpsAsked };
}

const source = (name: string) =>
  page.getByRole("textbox", { name: `Source of ${name}` });

/** Opens a file from the sidebar and scrolls it to a line. */
async function open(path: string, line = 1) {
  await row(path).click();
  await expect.element(source(path)).toBeVisible();
  await scrollToLine(line);
}

async function openInTools(path: string) {
  await button("Workspace: Services").click();
  await page.getByRole("menuitemradio", { name: /^Tools/ }).click();
  await button("core").click();
  await row(path).click();
  await expect.element(source(path)).toBeVisible();
}

async function returnToServices() {
  await button("Workspace: Tools").click();
  await page.getByRole("menuitemradio", { name: /^Services/ }).click();
}

const pressName = (line: number) =>
  page.getByText(`line_${line} = ${line}`, { exact: true }).click({
    modifiers: ["ControlOrMeta"],
    position: { x: 20, y: 10 },
    scroll: "none",
  });

async function expectCursorAt(line: number) {
  focusSource();
  await expect.poll(cursorLine).toBe(`line_${line} = ${line}`);
}

const isEnabled = (which: typeof goBack, enabled: boolean) =>
  expect
    .element(which)
    .toHaveAttribute("aria-disabled", enabled ? "false" : "true");

/** An answer that the test gives later. */
function held() {
  const { promise, resolve } = Promise.withResolvers<Reply<Found[]>>();
  return { answer: promise, give: resolve };
}

/** Long enough for an answer that came too late to have done something. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

test("F7 goes back and forward", async () => {
  await showJumps({
    "a.py:205": found(direct("b.py", 150)),
    "b.py:155": found(direct("c.py", 300)),
    "b.py:158": found(direct("d.py", 20)),
  });
  await open("a.py", 200);
  await isEnabled(goBack, false);
  await isEnabled(goForward, false);
  const leftA = scroller().scrollTop;
  await pressName(205);
  await expect.element(shownTab).toHaveAccessibleName("b.py");
  await expect.element(page.getByText("line_150 = 150")).toBeVisible();
  await expectCursorAt(150);

  await scrollToLine(148);
  const leftB = scroller().scrollTop;
  await pressName(155);
  await expect.element(shownTab).toHaveAccessibleName("c.py");
  await expectCursorAt(300);
  await isEnabled(goForward, false);

  await goBack.click();
  await expect.element(shownTab).toHaveAccessibleName("b.py");
  await goBack.click();
  await expect.element(shownTab).toHaveAccessibleName("a.py");
  await isEnabled(goBack, false);
  expect(scroller().scrollTop).toBe(leftA);
  await goForward.click();
  await expect.element(shownTab).toHaveAccessibleName("b.py");
  expect(scroller().scrollTop).toBe(leftB);
  await expectCursorAt(155);
  expect(scroller().scrollTop).toBe(leftB);
  await isEnabled(goForward, true);

  await pressName(158);
  await expect.element(shownTab).toHaveAccessibleName("d.py");
  await isEnabled(goForward, false);

  await row("a.py").click();
  await expect.element(shownTab).toHaveAccessibleName("a.py");
  await row("c.py").click();
  await expect.element(shownTab).toHaveAccessibleName("c.py");
  await goBack.click();
  await expect.element(shownTab).toHaveAccessibleName("a.py");
  await goBack.click();
  await expect.element(shownTab).toHaveAccessibleName("d.py");
  await expectCursorAt(20);
});

/** Goes back or forward to a file, and says whether each way leads on. */
async function go(
  where: typeof goBack,
  path: string,
  leadsOn: { back: boolean; forward: boolean },
) {
  await where.click();
  await expect.element(shownTab).toHaveAccessibleName(path);
  await isEnabled(goBack, leadsOn.back);
  await isEnabled(goForward, leadsOn.forward);
}
const onlyBack = { back: true, forward: false };
const onlyForward = { back: false, forward: true };
const bothWays = { back: true, forward: true };

async function openTabs(...paths: string[]) {
  for (const path of paths) {
    await row(path).dblClick();
    await expect.element(source(path)).toBeVisible();
  }
}

test.each<[string, () => Promise<unknown>]>([
  ["from the sidebar", () => row("b.py").click()],
  ["from the sidebar, for good", () => row("b.py").dblClick()],
  [
    "from the sidebar, by Enter",
    async () => {
      (row("c.py").element() as HTMLElement).focus();
      await userEvent.keyboard("{ArrowUp}{Enter}");
    },
  ],
  ["by its tab", () => tab("b.py").click()],
  ["by its tab, for good", () => tab("b.py").dblClick()],
  [
    "by a key in the tabs",
    async () => {
      shownTab.element().focus();
      await userEvent.keyboard("{ArrowLeft}");
    },
  ],
])(
  "a file opened %s is one step, and forgets what was forward",
  async (_, openIt) => {
    await showJumps({});
    await openTabs("b.py", "a.py", "c.py");
    await go(goBack, "a.py", bothWays);
    await scrollToLine(200);
    await clickInPlace("line_205 = 205");
    const { scrollTop } = scroller();
    await openIt();
    await expect.element(shownTab).toHaveAccessibleName("b.py");
    await isEnabled(goForward, false);
    await go(goBack, "a.py", bothWays);
    expect(scroller().scrollTop).toBe(scrollTop);
    await expectCursorAt(205);
    await go(goBack, "b.py", onlyForward);
  },
);

test("two files visited in turn are a step each time", async () => {
  await showJumps({});
  await openTabs("a.py", "b.py");
  await tab("a.py").click();
  await tab("b.py").click();
  await go(goBack, "a.py", bothWays);
  await go(goBack, "b.py", bothWays);
  await go(goBack, "a.py", onlyForward);
});

test("choosing the file that is shown is no step", async () => {
  const { host, disk } = await showJumps({});
  await open("a.py");
  await clickInPlace("line_12 = 12");
  await row("a.py").click();
  await tab("a.py").dblClick();
  disk["a.py"] = fileOf(["above = 1"], lines(1, 400));
  tellChanged(host, "a.py");
  await expect.element(page.getByText("above = 1")).toBeVisible();
  await isEnabled(goBack, false);
  await isEnabled(goForward, false);
});

test("files that took turns in the temporary tab come back in it", async () => {
  await showJumps({});
  await open("a.py", 70);
  await open("b.py");
  await open("c.py");
  await go(goBack, "b.py", bothWays);
  await go(goBack, "a.py", onlyForward);
  expect(firstVisibleLine()).toBe("line_70 = 70");
  expect(page.getByRole("tab").elements()).toHaveLength(1);
  await expect.element(shownTab).toHaveClass("temporary");
});

test("after a close, back leads to the file closed, in a temporary tab", async () => {
  await showJumps({});
  await openTabs("a.py", "b.py", "c.py");
  await scrollToLine(70);
  await button("Close c.py").click();
  await expect.element(shownTab).toHaveAccessibleName("b.py");
  await isEnabled(goForward, false);
  await go(goBack, "c.py", bothWays);
  expect(firstVisibleLine()).toBe("line_70 = 70");
  await expect.element(shownTab).toHaveClass("temporary");
  await go(goForward, "b.py", onlyBack);
});

test("tabs closed one after another come back one after another", async () => {
  await showJumps({});
  await openTabs("a.py", "b.py", "c.py");
  await button("Close c.py").click();
  await button("Close b.py").click();
  await expect.element(shownTab).toHaveAccessibleName("a.py");
  await go(goBack, "b.py", bothWays);
  await go(goBack, "c.py", bothWays);
  await go(goBack, "b.py", bothWays);
  await go(goBack, "a.py", onlyForward);
});

test("the file that shows after a close forgets nothing forward", async () => {
  await showJumps({});
  await openTabs("d.py", "a.py", "b.py", "c.py");
  await go(goBack, "b.py", bothWays);
  await go(goBack, "a.py", bothWays);
  await button("Close d.py").click();
  await isEnabled(goForward, true);
  await button("Close a.py").click();
  await expect.element(shownTab).toHaveAccessibleName("b.py");
  await go(goForward, "c.py", onlyBack);
  await go(goBack, "b.py", bothWays);
  await go(goBack, "a.py", bothWays);
});

test("a close keeps a step forward in the file that then shows", async () => {
  await showJumps({ "c.py:5": found(direct("a.py", 200)) });
  await openTabs("a.py");
  await clickInPlace("line_10 = 10");
  await openTabs("c.py");
  await pressName(5);
  await expectCursorAt(200);
  await go(goBack, "c.py", bothWays);
  await go(goBack, "a.py", onlyForward);
  await go(goForward, "c.py", bothWays);
  await button("Close c.py").click();
  await expect.element(shownTab).toHaveAccessibleName("a.py");
  await expectCursorAt(10);
  await isEnabled(goForward, true);
  await go(goForward, "a.py", onlyBack);
  await expectCursorAt(200);
});

test("the menu offers back and forward when the buttons do", async () => {
  const menus: Params<"menu.show">[] = [];
  await showJumps({}, undefined, {
    "menu.show": (menu) => {
      menus.push(menu);
      return { ok: true, value: undefined };
    },
  });
  const inMenu = () =>
    ["Back", "Forward"].map(
      (title) =>
        menus.at(-1)?.commands.find((command) => command.title === title)
          ?.isEnabled,
    );
  const bothOffer = async (...offered: [boolean, boolean]) => {
    await isEnabled(goBack, offered[0]);
    await isEnabled(goForward, offered[1]);
    await expect.poll(inMenu).toEqual(offered);
  };
  await expect.poll(inMenu).toEqual([false, false]);
  await open("a.py");
  await bothOffer(false, false);
  await open("b.py");
  await bothOffer(true, false);
  await goBack.click();
  await bothOffer(false, true);
  await button("Close a.py").click();
  await expect.element(panel).not.toBeInTheDocument();
  await expect.poll(inMenu).toEqual([true, true]);
});

test("F12 jumps from the name at the cursor, and the source keeps the focus", async () => {
  const { jumpsAsked } = await showJumps({
    "a.py:5": found(direct("b.py", 150)),
    "b.py:150": found(direct("b.py", 390)),
  });
  await open("a.py");
  await page
    .getByText("line_5 = 5")
    .click({ position: { x: 20, y: 10 }, scroll: "none" });
  await userEvent.keyboard("{ArrowLeft}");
  await settle();
  await userEvent.keyboard("{F12}");
  await expect.element(source("b.py")).toHaveFocus();
  expect(jumpsAsked()).toEqual([
    ["navigation.declaration", placeIn("a.py", 5)],
  ]);
  await userEvent.keyboard("{F12}");
  await expect.poll(cursorLine).toBe("line_390 = 390");
  await expect.element(page.getByText("line_390 = 390")).toBeVisible();
  await expect.element(source("b.py")).toHaveFocus();
});

test("back in one file is to where the cursor and the scroll were", async () => {
  await showJumps({ "a.py:205": found(direct("a.py", 20)) });
  await open("a.py", 200);
  const { scrollTop } = scroller();
  await pressName(205);
  await expectCursorAt(20);
  await goBack.click();
  await expect.poll(() => scroller().scrollTop).toBe(scrollTop);
  await expectCursorAt(205);
  expect(scroller().scrollTop).toBe(scrollTop);
  await goForward.click();
  await expectCursorAt(20);
});

test("the place left is where the view is when the answer comes", async () => {
  const later = held();
  await showJumps({ "a.py:205": later.answer });
  await open("a.py", 200);
  await pressName(205);
  await scrollToLine(210);
  const { scrollTop } = scroller();
  await settle();
  later.give(found(direct("b.py", 1)));
  await expect.element(shownTab).toHaveAccessibleName("b.py");
  await goBack.click();
  await expect.element(shownTab).toHaveAccessibleName("a.py");
  expect(scroller().scrollTop).toBe(scrollTop);
});

test("back finds the line that a change on disk moved", async () => {
  const { host, disk } = await showJumps({
    "a.py:205": found(direct("b.py", 1)),
  });
  await open("a.py", 200);
  await row("a.py").dblClick();
  await scrollToLine(200);
  await pressName(205);
  await expect.element(shownTab).toHaveAccessibleName("b.py");
  disk["a.py"] = fileOf(["above = 1", "above = 2"], lines(1, 400));
  tellChanged(host, "a.py");
  await settle();
  await goBack.click();
  await expect.element(shownTab).toHaveAccessibleName("a.py");
  expect(firstVisibleLine()).toBe("line_200 = 200");
  await expectCursorAt(205);
});

test("a jump opens a tab that is open already, and keeps a lasting one", async () => {
  await showJumps({ "a.py:5": found(direct("b.py", 390)) });
  await row("b.py").dblClick();
  await row("a.py").dblClick();
  await expect.element(source("a.py")).toBeVisible();
  await pressName(5);
  await expect.element(shownTab).toHaveAccessibleName("b.py");
  await expectCursorAt(390);
  await expect.element(tab("a.py")).toBeVisible();
  expect(page.getByRole("tab").elements()).toHaveLength(2);
});

test("back opens a tab again that was closed", async () => {
  await showJumps({ "a.py:5": found(direct("b.py", 150)) });
  await row("a.py").dblClick();
  await expect.element(source("a.py")).toBeVisible();
  await pressName(5);
  await expect.element(shownTab).toHaveAccessibleName("b.py");
  await button("Close a.py").click();
  await expect.element(tab("a.py")).not.toBeInTheDocument();
  await goBack.click();
  await expect.element(shownTab).toHaveAccessibleName("a.py");
  await expectCursorAt(5);
});

/** Jumps to line 150 of `b.py`, and reads on to line 300. */
async function readOn() {
  await showJumps({ "a.py:5": found(direct("b.py", 150)) });
  await row("d.py").dblClick();
  await row("a.py").dblClick();
  await expect.element(source("a.py")).toBeVisible();
  await pressName(5);
  await expectCursorAt(150);
  await scrollToLine(300);
  await clickInPlace("line_305 = 305");
  await expectCursorAt(305);
  return scroller().scrollTop;
}

async function expectLeftAt(scrollTop: number) {
  await expect.element(shownTab).toHaveAccessibleName("b.py");
  expect(scroller().scrollTop).toBe(scrollTop);
  await expectCursorAt(305);
  expect(scroller().scrollTop).toBe(scrollTop);
}

test.each<[string, () => Promise<void>]>([
  ["the sidebar", () => row("c.py").click()],
  ["the sidebar, for good", () => row("c.py").dblClick()],
  ["another tab", () => tab("d.py").click()],
  ["closing its tab", () => button("Close b.py").click()],
])("a place left by %s is found again as it was", async (_, leaveIt) => {
  const scrollTop = await readOn();
  await leaveIt();
  await expect.element(shownTab).not.toHaveAccessibleName("b.py");
  await goBack.click();
  await expectLeftAt(scrollTop);
  await goBack.click();
  await expect.element(shownTab).toHaveAccessibleName("a.py");
});

test("a place left is found again also while its tab stays open", async () => {
  const scrollTop = await readOn();
  await tab("b.py").dblClick();
  await row("c.py").click();
  await expect.element(source("c.py")).toBeVisible();
  await expect.element(tab("b.py")).toBeVisible();
  await goBack.click();
  await expectLeftAt(scrollTop);
});

test.each([
  ["has colors, back finds the place in the text it was left in", true, 200],
  ["is too large for colors, back finds the line it was on", false, 198],
])("of a file that changed and %s", async (_, highlight, first) => {
  const read = (text: string) => ({ kind: "text" as const, text, highlight });
  const lasting = fileOf(lines(1, 400), [""]);
  const { host, disk } = await showJumps(
    { "a.py:205": found(direct("b.py", 1)) },
    { "a.py": read(lasting), "b.py": long() },
  );
  await row("a.py").dblClick();
  await expect.element(source("a.py")).toBeVisible();
  scroller().scrollTop = ABOVE_FIRST_LINE + 199.5 * LINE_HEIGHT;
  await expect.poll(firstVisibleLine).toBe("line_200 = 200");
  await pressName(205);
  await expect.element(shownTab).toHaveAccessibleName("b.py");
  disk["a.py"] = read(fileOf(["above = 1", "above = 2"], [lasting]));
  tellChanged(host, "a.py");
  await settle();
  await goBack.click();
  await expect.element(shownTab).toHaveAccessibleName("a.py");
  await expect.poll(firstVisibleLine).toBe(`line_${first} = ${first}`);
});

test("back in a large file that became shorter is at its end", async () => {
  const large = (last: number) => ({
    kind: "text" as const,
    text: fileOf(lines(1, last)),
    highlight: false,
  });
  const { host, disk } = await showJumps(
    { "a.py:205": found(direct("b.py", 1)) },
    { "a.py": large(400), "b.py": long() },
  );
  await open("a.py", 200);
  await pressName(205);
  await expect.element(shownTab).toHaveAccessibleName("b.py");
  disk["a.py"] = large(100);
  tellChanged(host, "a.py");
  await goBack.click();
  await expect.element(shownTab).toHaveAccessibleName("a.py");
  await expectCursorAt(100);
  await expect.element(page.getByText("line_100 = 100")).toBeInViewport();
});

test("a file chosen in the sidebar forgets what was forward", async () => {
  await showJumps({ "a.py:5": found(direct("b.py", 150)) });
  await open("a.py");
  await pressName(5);
  await expectCursorAt(150);
  await go(goBack, "a.py", onlyForward);
  await open("d.py");
  await isEnabled(goForward, false);
  await go(goBack, "a.py", onlyForward);
});

test("a file that is gone says so when back leads to it", async () => {
  const { host, disk } = await showJumps({
    "a.py:5": found(direct("b.py", 150)),
  });
  await open("a.py");
  await pressName(5);
  await expect.element(shownTab).toHaveAccessibleName("b.py");
  delete disk["a.py"];
  tellChanged(host, "a.py");
  await goBack.click();
  await expect.element(panel.getByText(/^This file was deleted/)).toBeVisible();
  await isEnabled(goForward, true);
});

test("a file that can't be read is a step too", async () => {
  const message = "The disk is gone.";
  await showJumps({}, undefined, {
    "files.read": ({ path }) =>
      path === "b.py"
        ? { ok: false, error: { category: "unavailable", message } }
        : { ok: true, value: { kind: "text", text: long(), highlight: true } },
  });
  await open("a.py");
  await row("b.py").click();
  await expect.element(alert.getByText(message)).toBeVisible();
  await open("c.py");
  await go(goBack, "b.py", bothWays);
  await expect.element(alert.getByText(message)).toBeVisible();
  await go(goBack, "a.py", onlyForward);
});

test("a file that can't be read says so when back leads to it", async () => {
  let isBroken = false;
  await showJumps({ "a.py:5": found(direct("b.py", 1)) }, undefined, {
    "files.read": () =>
      isBroken
        ? {
            ok: false,
            error: { category: "unavailable", message: "The disk is gone." },
          }
        : { ok: true, value: { kind: "text", text: long(), highlight: true } },
  });
  await open("a.py");
  await pressName(5);
  await expect.element(shownTab).toHaveAccessibleName("b.py");
  isBroken = true;
  await goBack.click();
  await expect.element(alert.getByText("The disk is gone.")).toBeVisible();
  isBroken = false;
  await button("Try again").click();
  await expectCursorAt(5);
});

test("places of a repository that is removed are left out", async () => {
  let repositories = [shared, core];
  const { host } = await showJumps(
    {
      "a.py:5": found({
        ...direct("b.py", 9),
        place: { ...placeIn("b.py", 9), repository: core.id },
      }),
      "b.py:9": found(direct("c.py", 1)),
    },
    undefined,
    {
      "workspace.list": () => workspaceList([{ ...services, repositories }]),
    },
  );
  await open("a.py");
  await pressName(5);
  await expectCursorAt(9);
  await userEvent.keyboard("{F12}");
  await expect.element(shownTab).toHaveAccessibleName("c.py");
  repositories = [shared];
  host.tell("workspace.changed", { dropped: [core.id], located: [] });
  await expect.element(button("core")).not.toBeInTheDocument();
  await goBack.click();
  await expect.element(shownTab).toHaveAccessibleName("a.py");
  await isEnabled(goBack, false);
});

test("visits to a repository that is removed leave no step that does nothing", async () => {
  let repositories = [shared, core];
  const { host } = await showJumps({}, undefined, {
    "workspace.list": () => workspaceList([{ ...services, repositories }]),
  });
  await openTabs("c.py", "a.py");
  await clickInPlace("line_10 = 10");
  await button("core").click();
  for (const _ of [1, 2, 3]) {
    await row("b.py").nth(1).click();
    await expect.element(shownTab).toHaveAccessibleName("b.py");
    await tab("a.py").click();
    await expect.element(shownTab).toHaveAccessibleName("a.py");
  }
  repositories = [shared];
  host.tell("workspace.changed", { dropped: [core.id], located: [] });
  await expect.element(button("core")).not.toBeInTheDocument();
  await go(goBack, "c.py", onlyForward);
  await go(goForward, "a.py", onlyBack);
  await expectCursorAt(10);
});

test.each([
  ["", false],
  [", also in another workspace", true],
])(
  "visits to a located library leave no step that does nothing%s",
  async (_, isElsewhere) => {
    const library = "/code/shared/.venv/lib/alib.py";
    const { host } = await showJumps(
      { "a.py:5": found(direct(library, 9)) },
      { ...fourFiles(), [library]: long() },
      twoWorkspaces(),
    );
    await openTabs("a.py");
    await pressName(5);
    await expectCursorAt(9);
    await tab("a.py").click();
    await expect.element(shownTab).toHaveAccessibleName("a.py");
    await isEnabled(goBack, true);
    if (isElsewhere) await openInTools("d.py");
    host.tell("workspace.changed", { dropped: [], located: [shared.id] });
    await settle();
    if (isElsewhere) await returnToServices();
    await expect.element(shownTab).toHaveAccessibleName("a.py");
    await isEnabled(goBack, false);
    await isEnabled(goForward, false);
  },
);

test("library files of a folder that was located are left out", async () => {
  const library = "/code/shared/.venv/lib/alib.py";
  const { host } = await showJumps(
    {
      "a.py:5": found(direct(library, 9)),
      [`${library}:9`]: found(direct("c.py", 1)),
    },
    { ...fourFiles(), [library]: long() },
  );
  await open("a.py");
  await pressName(5);
  await expectCursorAt(9);
  await userEvent.keyboard("{F12}");
  await expect.element(shownTab).toHaveAccessibleName("c.py");
  host.tell("workspace.changed", { dropped: [], located: [shared.id] });
  await settle();
  await goBack.click();
  await expect.element(shownTab).toHaveAccessibleName("a.py");
});

test("each workspace has its own history", async () => {
  await showJumps(
    { "a.py:5": found(direct("b.py", 150)) },
    undefined,
    twoWorkspaces(),
  );
  await open("a.py");
  await pressName(5);
  await isEnabled(goBack, true);
  await openInTools("d.py");
  await isEnabled(goBack, false);
  await returnToServices();
  await expect.element(shownTab).toHaveAccessibleName("b.py");
  await goBack.click();
  await expect.element(shownTab).toHaveAccessibleName("a.py");
});

test("back and forward keep the focus, also when they come to an end", async () => {
  await showJumps({ "a.py:5": found(direct("b.py", 150)) });
  await open("a.py");
  await pressName(5);
  await expect.element(shownTab).toHaveAccessibleName("b.py");
  (goBack.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(shownTab).toHaveAccessibleName("a.py");
  await expect.element(source("a.py")).toBeVisible();
  await isEnabled(goBack, false);
  await expect.element(goBack).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await settle();
  await expect.element(shownTab).toHaveAccessibleName("a.py");
  await isEnabled(goForward, true);
  await expect.element(goBack).toHaveFocus();
});

/** Two jumps in flight, from the lines 5 and 9. */
async function jumpTwice() {
  const [first, second] = [held(), held()];
  await showJumps({ "a.py:5": first.answer, "a.py:9": second.answer });
  await open("a.py");
  await pressName(5);
  await pressName(9);
  return [first, second] as const;
}

test("a second jump replaces the first, whose answer comes later", async () => {
  const [first, second] = await jumpTwice();
  second.give(found(direct("c.py", 150)));
  await expect.element(shownTab).toHaveAccessibleName("c.py");
  first.give(found(direct("b.py", 150)));
  await settle();
  await expect.element(shownTab).toHaveAccessibleName("c.py");
});

test("the first of two jumps does nothing when it is answered first", async () => {
  const [first, second] = await jumpTwice();
  first.give(refused("Too slow."));
  await settle();
  await expect.element(alert).not.toBeInTheDocument();
  second.give(found(direct("c.py", 150)));
  await expect.element(shownTab).toHaveAccessibleName("c.py");
});

test.each<[string, () => Promise<unknown>, string]>([
  ["chose another tab", () => tab("d.py").click(), "d.py"],
  [
    "chose another tab and came back",
    async () => {
      await tab("d.py").click();
      await tab("a.py").click();
    },
    "a.py",
  ],
  ["closed the tab", () => button("Close a.py").click(), "d.py"],
  ["moved the cursor", () => clickInPlace("line_12 = 12"), "a.py"],
  [
    "changed the workspace",
    async () => {
      await button("Workspace: Services").click();
      await page.getByRole("menuitemradio", { name: /^Tools/ }).click();
      await button("core").click();
      await row("c.py").click();
    },
    "c.py",
  ],
])("a late answer does nothing once the user %s", async (_, act, shown) => {
  const later = held();
  await showJumps({ "a.py:5": later.answer }, undefined, twoWorkspaces());
  await row("d.py").dblClick();
  await row("a.py").dblClick();
  await expect.element(source("a.py")).toBeVisible();
  await pressName(5);
  await act();
  later.give(found(direct("b.py", 150)));
  await settle();
  await expect.element(tab("b.py")).not.toBeInTheDocument();
  await expect.element(alert).not.toBeInTheDocument();
  await expect.element(shownTab).toHaveAccessibleName(shown);
});

test("a late answer does nothing once the user went back", async () => {
  const later = held();
  await showJumps({
    "a.py:5": found(direct("a.py", 20)),
    "a.py:20": later.answer,
  });
  await open("a.py");
  await pressName(5);
  await expectCursorAt(20);
  await userEvent.keyboard("{F12}");
  await goBack.click();
  await expectCursorAt(5);
  later.give(found(direct("b.py", 150)));
  await settle();
  await expect.element(shownTab).toHaveAccessibleName("a.py");
});

test("a change on disk doesn't drop a jump", async () => {
  const later = held();
  const { host, disk } = await showJumps({ "a.py:5": later.answer });
  await open("a.py");
  await pressName(5);
  disk["a.py"] = fileOf(["above = 1"], lines(1, 400));
  tellChanged(host, "a.py");
  await expect.element(page.getByText("above = 1")).toBeVisible();
  later.give(found(direct("b.py", 150)));
  await expect.element(shownTab).toHaveAccessibleName("b.py");
});

test("a late answer leaves the focus where the user took it", async () => {
  const later = held();
  await showJumps({ "a.py:5": later.answer });
  await open("a.py");
  await pressName(5);
  (button("shared").element() as HTMLElement).focus();
  later.give(found(direct("b.py", 150)));
  await expect.element(source("b.py")).toBeVisible();
  await expect.element(button("shared")).toHaveFocus();
});

test("a line past the end of a file is its last line", async () => {
  await showJumps(
    { "a.py:5": found(direct("b.py", 900)) },
    { "a.py": long(), "b.py": fileOf(lines(1, 60)) },
  );
  await open("a.py");
  await pressName(5);
  await expect.element(shownTab).toHaveAccessibleName("b.py");
  await expectCursorAt(60);
  await expect.element(page.getByText("line_60 = 60")).toBeVisible();
});

test("a jump opens a file without colors, and one that is too large", async () => {
  await showJumps(
    {
      "a.py:5": found(direct("b.py", 150)),
      "b.py:150": found(direct("c.py", 9)),
    },
    {
      "a.py": long(),
      "b.py": { kind: "text", text: long(), highlight: false },
      "c.py": { kind: "too-large", bytes: 30_000_000 },
    },
  );
  await open("a.py");
  await pressName(5);
  await expectCursorAt(150);
  await userEvent.keyboard("{F12}");
  await expect.element(panel.getByText(/30,000,000 bytes/)).toBeVisible();
  await expect.element(panel).toHaveFocus();
  await goBack.click();
  await expectCursorAt(150);
});

test("no declaration is said, and nothing moves", async () => {
  await showJumps({});
  await open("a.py", 200);
  const { scrollTop } = scroller();
  await pressName(205);
  await expect
    .element(alert.getByText("No declaration found for line_205."))
    .toBeVisible();
  await expect.element(shownTab).toHaveAccessibleName("a.py");
  expect(scroller().scrollTop).toBe(scrollTop);
  await isEnabled(goBack, false);
  await button("Close").click();
  await expect.element(alert).not.toBeInTheDocument();
  await expect.element(source("a.py")).toHaveFocus();
});

test("what a jump says goes with the tab, the cursor and the next jump", async () => {
  const later = held();
  await showJumps({ "a.py:9": later.answer });
  await open("a.py");
  await pressName(5);
  await expect.element(alert).toBeVisible();
  await clickInPlace("line_12 = 12");
  await expect.element(alert).not.toBeInTheDocument();
  await pressName(5);
  await expect.element(alert).toBeVisible();
  await pressName(9);
  await expect.element(alert).not.toBeInTheDocument();
  later.give(refused("ty ended by itself."));
  await expect.element(alert.getByText("ty ended by itself.")).toBeVisible();
  await row("b.py").dblClick();
  await expect.element(alert).not.toBeInTheDocument();
  await open("a.py");
  await expect.element(alert).not.toBeInTheDocument();
});

test("a jump that gets no answer says so", async () => {
  await showJumps({}, undefined, {
    "navigation.declaration": () => {
      throw new Error("gone");
    },
  });
  await open("a.py");
  await pressName(5);
  await expect
    .element(alert.getByText(/^The app gave no answer/))
    .toBeVisible();
});

const usages = (name: string) =>
  page.getByRole("complementary", { name: `Usages of ${name}` });

async function pressF12At(line: number) {
  await page
    .getByText(`line_${line} = ${line}`, { exact: true })
    .click({ position: { x: 20, y: 10 }, scroll: "none" });
  await userEvent.keyboard("{F12}");
}

test.each([
  ["a Command-click on", () => pressName(5)],
  ["F12 at", () => pressF12At(5)],
])("%s a declaration lists its usages", async (_, ask) => {
  const { host } = await showJumps({ "a.py:5": found(direct("a.py", 5)) });
  await open("a.py");
  await ask();
  await expect.element(usages("line_5")).toBeVisible();
  expect(host.asked.at(-1)).toEqual([
    "usages.find",
    { search: expect.any(String), place: placeIn("a.py", 5) },
  ]);
  await expect.element(alert).not.toBeInTheDocument();
  await isEnabled(goBack, false);
});

test("a declaration chosen where it stands lists its usages", async () => {
  const several = found(direct("a.py", 5), direct("b.py", 7));
  await showJumps({ "a.py:5": several });
  await open("a.py");
  await pressName(5);
  await choices.getByRole("menuitem", { name: /^a\.py:5/ }).click();
  await expect.element(usages("line_5")).toBeVisible();
  await expect.element(choices).not.toBeInTheDocument();
  await isEnabled(goBack, false);
});

test("usages listed at a declaration come with what is wrong with it", async () => {
  const problem = "The copy in svc-live can't be read.";
  await showJumps({ "a.py:5": found({ ...direct("a.py", 5), problem }) });
  await open("a.py");
  await pressName(5);
  await expect.element(alert.getByText(problem)).toBeVisible();
  await expect.element(usages("line_5")).toBeVisible();
});

test("a jump goes by the key that is Command's on each system", async () => {
  const platform = vi.spyOn(navigator, "platform", "get");
  onTestFinished(() => platform.mockRestore());
  const { jumpsAsked } = await showJumps({
    "a.py:5": found(direct("a.py", 100)),
  });
  await open("a.py");
  const send = (type: string, at: number, held: MouseEventInit) => {
    const line = page.getByText(`line_${at} = ${at}`, { exact: true });
    const { left, top } = line.element().getBoundingClientRect();
    line.element().dispatchEvent(
      new MouseEvent(type, {
        clientX: left + 20,
        clientY: top + 10,
        buttons: type === "mousedown" || type === "mousemove" ? 1 : 0,
        detail: 1,
        bubbles: true,
        cancelable: true,
        ...held,
      }),
    );
  };
  const jumpsAfter = async (held: MouseEventInit, to = 5) => {
    send("mousedown", 5, held);
    if (to !== 5) send("mousemove", to, held);
    send("mouseup", to, held);
    send("click", to, held);
    await settle();
    return jumpsAsked().length;
  };
  platform.mockReturnValue("MacIntel");
  expect(await jumpsAfter({ ctrlKey: true })).toBe(0);
  expect(await jumpsAfter({ ctrlKey: true, metaKey: true })).toBe(0);
  platform.mockReturnValue("Linux x86_64");
  expect(await jumpsAfter({ metaKey: true })).toBe(0);
  expect(await jumpsAfter({ ctrlKey: true }, 7)).toBe(0);
  expect(await jumpsAfter({ ctrlKey: true })).toBe(1);
  await expectCursorAt(100);
});

test("a press beside a name asks nothing and says nothing", async () => {
  const { jumpsAsked } = await showJumps(
    {},
    {
      "a.py": "name = 1\n    indented",
    },
  );
  await row("a.py").click();
  const line = (text: string) => page.getByText(text, { exact: true });
  const press = (text: string, x: number) =>
    line(text).click({ modifiers: ["ControlOrMeta"], position: { x, y: 10 } });
  await press("name = 1", 300);
  await press("name = 1", 58);
  await press("    indented", 300);
  await press("name = 1", 43);
  await press("name = 1", 34);
  await press("    indented", 4);
  await press("    indented", 30);
  await page
    .elementLocator(scroller())
    .click({ modifiers: ["ControlOrMeta"], position: { x: 110, y: 400 } });
  await line("name = 1").click({ position: { x: 5, y: 10 } });
  await settle();
  expect(jumpsAsked()).toEqual([]);
  await expect.element(alert).not.toBeInTheDocument();
  await press("    indented", 60);
  await expect.poll(jumpsAsked).toHaveLength(1);
});

test("F12 without a name at the cursor says what to do", async () => {
  const { jumpsAsked } = await showJumps({}, { "a.py": "\nname = 1\n" });
  await row("a.py").click();
  await expect.element(source("a.py")).toBeVisible();
  focusSource();
  await userEvent.keyboard("{F12}");
  await expect
    .element(alert.getByText(/Put the cursor on a name/))
    .toBeVisible();
  expect(jumpsAsked()).toEqual([]);
});

test("a refused jump in untrusted Rust offers the trust until it is asked for", async () => {
  const trusted: unknown[] = [];
  const managed = Promise.withResolvers<Reply<void>>();
  const tool = { ...shared, languages: ["rust" as const] };
  const { host } = await showJumps(
    { "lib.rs:1": refused("Only once you trust it.", "check-failed") },
    { "lib.rs": "main\n", "a.py": "name\n" },
    {
      "workspace.list": () =>
        workspaceList([{ ...services, repositories: [tool] }]),
      "workspace.manage": () => managed.promise,
      "workspace.trust": (given) => {
        trusted.push(given);
        return { ok: true, value: { ...tool, trusted: true } };
      },
    },
  );
  await row("lib.rs").click();
  await page
    .getByText("main")
    .click({ modifiers: ["ControlOrMeta"], position: { x: 20, y: 10 } });
  await expect
    .element(alert.getByText("Only once you trust it."))
    .toBeVisible();
  const trust = alert.getByRole("button", { name: "Trust shared" });
  const app = page.elementLocator(document.querySelector(".app") as Element);
  host.tell("command.run", { page: "main", id: "workspace.manage" });
  await expect.element(app).toHaveAttribute("aria-busy", "true");
  await trust.click();
  await expect.element(trust).toBeVisible();
  expect(trusted).toEqual([]);
  managed.resolve({ ok: true, value: undefined });
  await expect.element(app).toHaveAttribute("aria-busy", "false");
  await trust.click();
  expect(trusted).toEqual([{ repository: shared.id, path: shared.path }]);
  await expect.element(alert).not.toBeInTheDocument();
});

test.each([
  ["Python in an untrusted repository", "a.py", false],
  ["Rust in a trusted one", "lib.rs", true],
])("a refused jump in %s offers no trust", async (_, path, trusted) => {
  await showJumps(
    { [`${path}:1`]: refused("Not now.") },
    { [path]: "main\n" },
    {
      "workspace.list": () =>
        workspaceList([
          { ...services, repositories: [{ ...shared, trusted }] },
        ]),
    },
  );
  await row(path).click();
  await page
    .getByText("main")
    .click({ modifiers: ["ControlOrMeta"], position: { x: 20, y: 10 } });
  await expect.element(alert.getByText("Not now.")).toBeVisible();
  await expect.element(button("Trust shared")).not.toBeInTheDocument();
});

const matched: Found = {
  ...direct("b.py", 150),
  installedCopy: placeIn("/code/shared/.venv/lib/b.py", 40),
};

test("a place found through an installed copy says so, and opens the installed copy", async () => {
  await showJumps(
    { "a.py:5": found(matched) },
    { ...fourFiles(), "/code/shared/.venv/lib/b.py": long() },
  );
  await open("a.py");
  await expect.element(throughCopy).not.toBeInTheDocument();
  await pressName(5);
  await expect.element(throughCopy).toBeVisible();
  await expectCursorAt(150);
  await clickInPlace("line_152 = 152");
  await expect.element(throughCopy).toBeVisible();

  await installed.click();
  await expect
    .element(shownTab)
    .toHaveAccessibleName(/read-only library code$/);
  await expect.element(throughCopy).not.toBeInTheDocument();
  await expect.element(source("b.py")).toHaveFocus();
  await expectCursorAt(40);

  await goBack.click();
  await expect.element(throughCopy).toBeVisible();
  await expectCursorAt(152);
  await goBack.click();
  await expect.element(shownTab).toHaveAccessibleName("a.py");
  await expect.element(throughCopy).not.toBeInTheDocument();
});

test("the mark goes when a jump comes to the file without a match", async () => {
  await showJumps({
    "a.py:5": found(matched),
    "b.py:150": found(direct("b.py", 20)),
  });
  await open("a.py");
  await pressName(5);
  await expect.element(throughCopy).toBeVisible();
  await expectCursorAt(150);
  await userEvent.keyboard("{F12}");
  await expectCursorAt(20);
  await expect.element(throughCopy).not.toBeInTheDocument();
});

test("what is wrong with a place is said where the jump goes", async () => {
  const problem = "Another declaration can't be opened: it is gone.";
  await showJumps({
    "a.py:5": found({ ...direct("b.py", 150), problem }),
    "b.py:150": found({ ...direct("b.py", 20), problem }),
  });
  await open("a.py");
  await pressName(5);
  await expect.element(shownTab).toHaveAccessibleName("b.py");
  await expect.element(alert.getByText(problem)).toBeVisible();
  await expectCursorAt(150);
  await goBack.click();
  await expect.element(alert).not.toBeInTheDocument();
  await goForward.click();
  await expectCursorAt(150);
  await userEvent.keyboard("{F12}");
  await expectCursorAt(20);
  await expect.element(alert.getByText(problem)).toBeVisible();
});

const several = found(
  direct("src/one/client.py", 12),
  { ...matched, place: placeIn("src/two/client.py", 7) },
  { ...direct("c.py", 300), problem: "Not all is known." },
);

test("several declarations are listed, and one is chosen by keyboard", async () => {
  await showJumps({ "a.py:205": several });
  await open("a.py", 200);
  await pressName(205);
  await expect
    .element(choices)
    .toHaveAccessibleName("Declarations of line_205");
  const items = choices.getByRole("menuitem");
  await expect.element(items.first()).toHaveFocus();
  expect(items.elements().map(({ textContent }) => textContent)).toEqual([
    "client.py:12shared/src/one",
    "client.py:7shared/src/twoThrough an installed copy",
    "c.py:300sharedNot all is known.",
  ]);
  const { left, top } = choices.element().getBoundingClientRect();
  const name = page.getByText("line_205 = 205").element();
  expect(top).toBeGreaterThanOrEqual(name.getBoundingClientRect().bottom - 2);
  const fromName = left - name.getBoundingClientRect().left;
  expect(fromName).toBeGreaterThanOrEqual(0);
  expect(fromName).toBeLessThan(60);
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(items.nth(1)).toHaveFocus();
  await userEvent.keyboard("{ArrowUp}{ArrowUp}");
  await expect.element(items.last()).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(shownTab).toHaveAccessibleName("c.py");
  await expect.element(choices).not.toBeInTheDocument();
  await expect.element(source("c.py")).toHaveFocus();
  await expectCursorAt(300);
  await expect.element(alert.getByText("Not all is known.")).toBeVisible();
  await goBack.click();
  await expectCursorAt(205);
});

test.each<[string, () => Promise<unknown>]>([
  ["Escape", () => userEvent.keyboard("{Escape}")],
  ["Tab", () => userEvent.keyboard("{Tab}")],
  ["a click outside", () => clickInPlace("line_20 = 20")],
])("%s closes the list, and nothing moves", async (_, close) => {
  await showJumps({ "a.py:2": several });
  await open("a.py");
  await pressName(2);
  await expect.element(choices).toBeVisible();
  await close();
  await expect.element(choices).not.toBeInTheDocument();
  await expect.element(shownTab).toHaveAccessibleName("a.py");
  await expect.element(source("a.py")).toHaveFocus();
  await isEnabled(goBack, false);
  await pressName(2);
  await expect.element(choices).toBeVisible();
});

test("a choice in the same file goes there and gives the focus back", async () => {
  await showJumps({
    "a.py:2": found(direct("a.py", 300), direct("a.py", 390)),
  });
  await open("a.py");
  await pressName(2);
  await choices.getByRole("menuitem").last().click();
  await expect.poll(cursorLine).toBe("line_390 = 390");
  await expect.element(source("a.py")).toHaveFocus();
});

test("many long declarations stay inside the window", async () => {
  const folder = "a_long_folder_name/".repeat(12);
  const many = Array.from({ length: 150 }, (_, line) =>
    direct(`${folder}client.py`, line + 1),
  );
  await showJumps({ "a.py:2": found(...many), "a.py:30": found(...many) });
  await open("a.py");
  for (const line of [2, 30]) {
    await pressName(line);
    await expect.element(choices).toBeVisible();
    const box = choices.element().getBoundingClientRect();
    expect(box.top).toBeGreaterThanOrEqual(0);
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.right).toBeLessThanOrEqual(innerWidth);
    expect(box.bottom).toBeLessThanOrEqual(innerHeight);
    await userEvent.keyboard("{End}");
    const last = choices.getByRole("menuitem").last();
    await expect.element(last).toHaveFocus();
    await expect.element(last).toBeInViewport();
    expect(last.element().scrollWidth).toBe(last.element().clientWidth);
    await userEvent.keyboard("{Escape}");
    await expect.element(choices).not.toBeInTheDocument();
  }
});

test.each(["light", "dark"] as const)(
  "what jumps show can be read in %s",
  async (scheme) => {
    await showIn(scheme);
    await showJumps({
      "a.py:5": found(matched),
      "b.py:150": several,
    });
    await open("a.py");
    await pressName(6);
    await expect.element(alert).toBeVisible();
    expectReadable();
    await pressName(5);
    await expect.element(throughCopy).toBeVisible();
    await expectCursorAt(150);
    await userEvent.keyboard("{F12}");
    await expect.element(choices).toBeVisible();
    expectReadable();
  },
);

function expectReadable() {
  const texts = textsInSight();
  expect(texts).not.toEqual([]);
  for (const { text, contrast } of texts) {
    expect(contrast, text).toBeGreaterThanOrEqual(4.5);
  }
}

test("the list stays in the window for a cursor scrolled out of sight", async () => {
  await showJumps({ "a.py:5": several });
  await open("a.py");
  await page
    .getByText("line_5 = 5")
    .click({ position: { x: 20, y: 10 }, scroll: "none" });
  await scrollToLine(300);
  await userEvent.keyboard("{F12}");
  await expect.element(choices).toBeVisible();
  const box = choices.element().getBoundingClientRect();
  expect(box.top).toBeGreaterThanOrEqual(0);
  expect(box.bottom).toBeLessThanOrEqual(innerHeight);
});

test("a jump works far along a very long line", async () => {
  const far = "word ".repeat(20_000);
  const { jumpsAsked } = await showJumps(
    { "a.py:1": several },
    { ...fourFiles(), "a.py": `${far}\n${far}` },
  );
  await row("a.py").click();
  await expect.element(source("a.py")).toBeVisible();
  scroller().scrollLeft = 300_000;
  await settle();
  const { top } = scroller().getBoundingClientRect();
  await page.elementLocator(scroller()).click({
    modifiers: ["ControlOrMeta"],
    position: { x: 200, y: 20 },
  });
  await expect.element(choices).toBeVisible();
  expect(jumpsAsked()).toHaveLength(1);
  await userEvent.keyboard("{Escape}");
  scroller().scrollLeft = 0;
  await settle();
  await userEvent.keyboard("{F12}");
  await expect.element(choices).toBeVisible();
  expect(jumpsAsked()).toHaveLength(2);
  const box = choices.element().getBoundingClientRect();
  expect(box.left).toBeGreaterThanOrEqual(0);
  expect(box.right).toBeLessThanOrEqual(innerWidth);
  expect(box.top).toBeGreaterThan(top);
});

const elsewhere = (line: number): Found => ({
  ...direct("b.py", line),
  place: { ...placeIn("b.py", line), repository: core.id },
});

test("a declaration in a repository that was removed says so", async () => {
  await showJumps({ "a.py:5": found(elsewhere(9)) });
  await open("a.py");
  await pressName(5);
  await expect
    .element(
      alert.getByText(
        "b.py is in a repository that was removed from this workspace. Its files stay where they are: add it again in Manage Workspaces to open them.",
      ),
    )
    .toBeVisible();
  await expect.element(shownTab).toHaveAccessibleName("a.py");
  await isEnabled(goBack, false);
});

test("the list closes when one of its repositories is removed", async () => {
  let repositories = [shared, core];
  const { host } = await showJumps(
    { "a.py:5": found(elsewhere(9), direct("c.py", 20), direct("d.py", 20)) },
    undefined,
    {
      "workspace.list": () => workspaceList([{ ...services, repositories }]),
    },
  );
  await open("a.py");
  await pressName(5);
  const items = choices.getByRole("menuitem");
  await expect.element(items.first()).toHaveFocus();
  expect(items.elements()).toHaveLength(3);
  repositories = [shared];
  host.tell("workspace.changed", { dropped: [core.id], located: [] });
  await expect.element(choices).not.toBeInTheDocument();
  await expect.element(source("a.py")).toHaveFocus();
  await pressName(5);
  await expect.poll(() => items.elements().length).toBe(2);
});

test("a selection is as it was left, in another tab and after Back", async () => {
  await showFiles(fourFiles());
  await row("a.py").dblClick();
  await expect.element(source("a.py")).toBeVisible();
  await lineOf(3).click({ scroll: "none" });
  await userEvent.keyboard("{Shift>}{ArrowUp}{/Shift}");
  const left = selection();
  expect(left).toEqual({
    text: expect.stringContaining("\n"),
    endsAtStart: true,
  });
  await open("b.py");
  expect(selection().text).toBe("");
  await tab("a.py").click();
  await expect.element(source("a.py")).toBeVisible();
  expect(selection()).toEqual(left);

  await open("b.py");
  await goBack.click();
  await expect.element(source("a.py")).toBeVisible();
  expect(selection()).toEqual(left);
  await lineOf(5).click({ scroll: "none" });
  await open("b.py");
  await goBack.click();
  await expect.element(source("a.py")).toBeVisible();
  expect(selection().text).toBe("");
});
