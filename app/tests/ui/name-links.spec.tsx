import { EditorView } from "@codemirror/view";
import { flushSync } from "react-dom";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import type {
  Found,
  Payload,
  Reply,
  ServerStatus,
} from "../../host/contract.ts";
import { contrastOn, groundOf, showIn } from "../support/contrast.ts";
import { type LiveAnswers, shared } from "../support/recorded-host.ts";
import {
  button,
  type Disk,
  panel,
  row,
  showFiles,
  shownTab,
  tellChanged,
} from "../support/shown-files.tsx";
import {
  cursorLine,
  fileOf,
  focusSource,
  lineOf,
  lines,
  middleOf,
  mouse,
  rest,
  scroller,
} from "../support/source.ts";

type Answer = Reply<Found[]> | Promise<Reply<Found[]>>;

const isMac = navigator.platform.startsWith("Mac");

/** The held key goes with each move and press of the pointer. */
const hold = () => userEvent.keyboard("{ControlOrMeta>}");
const release = () => userEvent.keyboard("{/ControlOrMeta}");
afterEach(release);

const at = (path: string, line: number, column = 0) => ({
  repository: shared.id,
  path,
  line: line - 1,
  column,
});
const direct = (path: string, line: number): Found => ({
  place: at(path, line),
  installedCopy: null,
  problem: null,
});
const found = (...value: Found[]): Reply<Found[]> => ({ ok: true, value });
const refused: Reply<Found[]> = {
  ok: false,
  error: { category: "unavailable", message: "ty ended by itself." },
};

const python: ServerStatus = {
  repository: shared.id,
  language: "python",
  state: "ready",
  problem: null,
};

/** Shows `a.py`, whose server is ready, with these declarations by line. */
async function showNames(
  answers: Record<number, Answer | (() => Answer)>,
  {
    disk = {},
    servers = [python],
  }: { disk?: Disk; servers?: ServerStatus[] } = {},
  others: Partial<LiveAnswers> = {},
) {
  const whole = {
    "a.py": fileOf(lines(1, 400)),
    "b.py": fileOf(lines(1, 400)),
    ...disk,
  };
  const host = await showFiles(whole, {
    "navigation.declaration": ({ line }) => {
      const answer = answers[line + 1] ?? found();
      return typeof answer === "function" ? answer() : answer;
    },
    // A signature would cover the names above the one it is of.
    "navigation.hover": () => ({ ok: true, value: null }),
    ...others,
  });
  if (servers.length > 0) host.tell("servers.changed", servers);
  await row("a.py").dblClick();
  await expect.element(page.getByRole("textbox")).toBeVisible();
  const asked = () =>
    host.asked
      .filter(([name]) => name === "navigation.declaration")
      .map(([, place]) => (place as Found["place"]).line + 1);
  return { host, disk: whole, asked };
}

const press = (at: number, x = 20) =>
  lineOf(at).click({ position: { x, y: 10 }, scroll: "none" });

const linkElement = () => document.querySelector(".cm-name-link");
/** The text that looks like a link. */
function linked() {
  const link = linkElement();
  if (!link || getComputedStyle(link).textDecorationLine === "none") return;
  return link.textContent;
}
const expectLink = (text: string | undefined) => expect.poll(linked).toBe(text);

/** The link would have been asked for, and shown, by then. */
const PAST_WAIT_MS = 200;
const settle = () =>
  new Promise((resolve) => setTimeout(resolve, PAST_WAIT_MS));

function later() {
  const { promise, resolve } = Promise.withResolvers<Reply<Found[]>>();
  return { answer: promise, give: resolve };
}

/**
 * Playwright can take longer than the wait for a move of the real pointer.
 * Returns when it was there.
 */
function passOver(at: number, held: MouseEventInit = {}): number {
  const move = new MouseEvent("mousemove", { ...inLine(at), ...held });
  const time = performance.now();
  lineOf(at).element().dispatchEvent(move);
  return time;
}

/** For an event of a pointer that is in the name of the line. */
function inLine(at: number): MouseEventInit {
  const { left, top } = lineOf(at).element().getBoundingClientRect();
  return { clientX: left + 20, clientY: top + 10, bubbles: true };
}
const command = { metaKey: isMac, ctrlKey: !isMac };

const usages = (name: string) =>
  page.getByRole("complementary", { name: `Usages of ${name}` });
const choices = page.getByRole("menu", { name: "Declarations of line_5" });
const alert = panel.getByRole("alert");

test("F25 shows names as links", async () => {
  const { host, asked } = await showNames({
    5: found(direct("b.py", 100)),
    9: found(direct("a.py", 9)),
  });
  await rest(5);
  await settle();
  expect(asked()).toEqual([]);
  await expectLink(undefined);

  await hold();
  await expectLink("line_5");
  await release();
  await expectLink(undefined);

  await rest(7);
  await hold();
  await expect.poll(asked).toEqual([5, 7]);
  await settle();
  await expectLink(undefined);

  await rest(5);
  await expectLink("line_5");
  await rest(5, 300);
  await expectLink(undefined);

  await rest(9);
  await expectLink("line_9");
  expect(asked()).toEqual([5, 7, 5, 9]);
  await press(9);
  await expect.element(usages("line_9")).toBeVisible();
  expect(host.asked.at(-1)).toEqual([
    "usages.find",
    { search: expect.any(String), place: at("a.py", 9) },
  ]);

  await rest(5);
  await expectLink("line_5");
  await press(5);
  await expect.element(shownTab).toHaveAccessibleName("b.py");
  focusSource();
  await expect.poll(cursorLine).toBe("line_100 = 100");
  expect(asked()).toEqual([5, 7, 5, 9, 5]);
});

test("a name is asked for once while the pointer stays on it", async () => {
  const { asked } = await showNames({ 5: found(direct("b.py", 1)) });
  await hold();
  await rest(5);
  await expectLink("line_5");
  await rest(5, 12);
  await rest(5, 30);
  await expectLink("line_5");
  await release();
  await expectLink(undefined);
  await hold();
  await expectLink("line_5");
  await rest(5, 15);
  await settle();
  expect(asked()).toEqual([5]);
});

test.each<[string, Answer]>([
  ["without a declaration", found()],
  ["whose declaration can't be found", refused],
])("a name %s is asked for once, and shows nothing", async (_, answer) => {
  const { asked } = await showNames({ 5: answer });
  await hold();
  await rest(5);
  await expect.poll(asked).toEqual([5]);
  await release();
  await hold();
  await rest(5, 30);
  await settle();
  expect(asked()).toEqual([5]);
  await expectLink(undefined);
  await expect.element(alert).not.toBeInTheDocument();
  await press(5);
  await expect.element(alert).toBeVisible();
  await settle();
  expect(asked()).toEqual([5, 5]);
});

/** The usages show beside the name, which the pointer is still on. */
async function showClicked() {
  const known = await showNames({ 9: found(direct("a.py", 9)) });
  await hold();
  await rest(9);
  await expectLink("line_9");
  await press(9);
  await expect.element(usages("line_9")).toBeVisible();
  await settle();
  return known;
}

test("a click doesn't ask again for its name until the pointer moves", async () => {
  const { asked } = await showClicked();
  expect(asked()).toEqual([9]);
  await expectLink(undefined);
  await rest(9, 30);
  await expectLink("line_9");
  expect(asked()).toEqual([9, 9]);
});

test("a change after a click asks again while the key is held", async () => {
  const { host, asked } = await showClicked();
  tellChanged(host, "b.py");
  await expectLink("line_9");
  expect(asked()).toEqual([9, 9]);
});

test("the pointer rests on a name for 100 ms before it is asked for", async () => {
  let askedAt = 0;
  const { asked } = await showNames({
    9: () => {
      askedAt = performance.now();
      return found();
    },
  });
  for (const at of [5, 6, 7, 8]) passOver(at, command);
  const last = passOver(9, command);
  await expect.poll(asked).toEqual([9]);
  // The browser's clock and its timers can differ by a millisecond.
  expect(askedAt - last).toBeGreaterThanOrEqual(99);
  passOver(5, command);
  passOver(5);
  await settle();
  passOver(6, command);
  document
    .querySelector(".cm-content")
    ?.dispatchEvent(new MouseEvent("mouseleave"));
  await settle();
  expect(asked()).toEqual([9]);
});

/** The answer for line 5 is on its way. */
async function showWaiting(answers: Parameters<typeof showNames>[0] = {}) {
  const first = later();
  const { asked } = await showNames({ ...answers, 5: first.answer });
  await hold();
  await rest(5);
  await expect.poll(asked).toEqual([5]);
  return { first, asked };
}

test("one name is asked for at a time, and then only the newest", async () => {
  const { first, asked } = await showWaiting({ 8: found(direct("b.py", 1)) });
  for (const at of [6, 7, 8]) {
    await rest(at);
    await settle();
    expect(asked()).toEqual([5]);
  }
  first.give(found(direct("b.py", 1)));
  await expectLink("line_8");
  expect(asked()).toEqual([5, 8]);
});

test("a name that waits for its turn isn't asked for once it is left", async () => {
  const { first, asked } = await showWaiting();
  await rest(8);
  await settle();
  await rest(8, 300);
  first.give(found());
  await settle();
  expect(asked()).toEqual([5]);
});

const leaveWindow = () => dispatchEvent(new FocusEvent("blur"));

test.each<[string, () => unknown]>([
  ["the end of Command", release],
  ["the window losing the focus", leaveWindow],
  ["Command-C", () => userEvent.keyboard("c")],
  ["Command-F", () => userEvent.keyboard("f")],
  ["Escape", () => userEvent.keyboard("{Escape}")],
  ["a pointer beside the source", () => button("shared").first().hover()],
  ["a pointer beside the name", () => rest(5, 300)],
  ["a scroll", () => scroller().scrollBy({ top: 21 })],
])("%s takes the link away, and it stays away", async (_, end) => {
  await showNames({ 5: found(direct("b.py", 1)) });
  await hold();
  await rest(5);
  await expectLink("line_5");
  await end();
  await expectLink(undefined);
  await settle();
  await expectLink(undefined);
});

test("the key asks nothing once the pointer has left the source", async () => {
  const { asked } = await showNames({ 5: found(direct("b.py", 1)) });
  await rest(5);
  await button("shared").first().hover();
  await hold();
  await settle();
  expect(asked()).toEqual([]);
  await expectLink(undefined);
});

test("the pointer looks for no name while the key isn't held", async () => {
  const { host } = await showNames({ 5: found(direct("b.py", 1)) });
  const looks = vi.spyOn(EditorView.prototype, "posAndSideAtCoords");
  onTestFinished(() => looks.mockRestore());
  for (const at of [3, 4, 5]) passOver(at);
  tellChanged(host, "b.py");
  expect(looks).not.toHaveBeenCalled();
  passOver(5, command);
  expect(looks).toHaveBeenCalled();
  await expectLink("line_5");
});

test("a shortcut with Shift takes the link away by its letter only", async () => {
  await showNames({ 5: found(direct("b.py", 1)) });
  await hold();
  await rest(5);
  await expectLink("line_5");
  await userEvent.keyboard("{Shift>}");
  await settle();
  await expectLink("line_5");
  await userEvent.keyboard("{/Shift}");
  await settle();
  await expectLink("line_5");
});

test("a window without the focus shows no link, as it hears no key", async () => {
  const { asked } = await showNames({ 5: found(direct("b.py", 1)) });
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  onTestFinished(() => focus.mockRestore());
  await hold();
  await rest(5);
  await settle();
  expect(asked()).toEqual([]);
  focus.mockReturnValue(true);
  await rest(5, 30);
  await expectLink("line_5");
});

type Known = Awaited<ReturnType<typeof showNames>>;

const outdated: [string, (known: Known) => unknown][] = [
  [
    "another text",
    ({ host, disk }) => {
      disk["a.py"] = fileOf(["new = 0"], lines(2, 400));
      tellChanged(host, "a.py");
    },
  ],
  ["a change of another file", ({ host }) => tellChanged(host, "b.py")],
  [
    "a change of its server",
    ({ host }) => host.tell("servers.changed", [python]),
  ],
  [
    "a change of the workspace",
    ({ host }) => {
      const nothing: Payload<"workspace.changed"> = {
        dropped: [],
        located: [],
      };
      host.tell("workspace.changed", nothing);
    },
  ],
];

test.each(outdated)("%s asks again, also for a click", async (_, change) => {
  let target = direct("b.py", 100);
  const known = await showNames({ 5: () => found(target) });
  await hold();
  await rest(5);
  await expectLink("line_5");
  target = direct("b.py", 200);
  await change(known);
  await expect.poll(known.asked).toEqual([5, 5]);
  await expectLink("line_5");
  await press(5);
  await expect.element(shownTab).toHaveAccessibleName("b.py");
  focusSource();
  await expect.poll(cursorLine).toBe("line_200 = 200");
  expect(known.asked()).toEqual([5, 5]);
});

test.each<[string, Answer]>([
  ["no longer has a declaration", found()],
  ["can't be asked for any more", refused],
])("a link goes once its name %s", async (_, next) => {
  let answer: Answer = found(direct("b.py", 1));
  const { host, asked } = await showNames({ 5: () => answer });
  await hold();
  await rest(5);
  await expectLink("line_5");
  answer = next;
  tellChanged(host, "b.py");
  await expectLink(undefined);
  await settle();
  expect(asked()).toEqual([5, 5]);
});

test("a file that keeps changing neither hides the link nor asks each time", async () => {
  const { host, asked } = await showNames({ 5: found(direct("b.py", 1)) });
  await hold();
  await rest(5);
  await expectLink("line_5");
  let gone = 0;
  const watched = new MutationObserver(() => {
    if (!linkElement()) gone++;
  });
  watched.observe(scroller(), { childList: true, subtree: true });
  onTestFinished(() => watched.disconnect());
  const started = performance.now();
  let changes = 0;
  while (performance.now() - started < 1000) {
    tellChanged(host, "b.py");
    changes++;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const waits = Math.ceil((performance.now() - started) / 100);
  expect(gone).toBe(0);
  expect(changes).toBeGreaterThan(waits);
  expect(asked().length).toBeGreaterThan(2);
  expect(asked().length).toBeLessThanOrEqual(1 + waits);
});

test("a change asks nothing without the key, or away from the source", async () => {
  const { host, asked } = await showNames({ 5: found(direct("b.py", 1)) });
  await rest(5);
  tellChanged(host, "b.py");
  await settle();
  await hold();
  await expectLink("line_5");
  await release();
  tellChanged(host, "b.py");
  await settle();
  expect(asked()).toEqual([5]);
  await hold();
  await expectLink("line_5");
  await button("shared").first().hover();
  tellChanged(host, "b.py");
  await settle();
  expect(asked()).toEqual([5, 5]);
});

test.each(outdated)(
  "an answer that comes after %s is dropped, and asked for again",
  async (_, change) => {
    const answers = [later(), later()];
    let count = 0;
    const known = await showNames({
      5: () => (answers[count++] as (typeof answers)[0]).answer,
    });
    await rest(5);
    await hold();
    await expect.poll(known.asked).toEqual([5]);
    await change(known);
    await settle();
    answers[0]?.give(found(direct("b.py", 1)));
    await expect.poll(known.asked).toEqual([5, 5]);
    await settle();
    await expectLink(undefined);
    answers[1]?.give(found(direct("b.py", 2)));
    await expectLink("line_5");
  },
);

test.each<[string, () => unknown]>([
  ["a scroll", () => scroller().scrollBy({ top: 21 })],
  ["a cursor moved by key", () => userEvent.keyboard("a")],
  ["a pointer that moved on", () => rest(7)],
])("an answer that comes after %s is dropped", async (_, change) => {
  const first = later();
  const { asked } = await showNames({ 5: first.answer });
  await press(3);
  await rest(5);
  await hold();
  await expect.poll(asked).toEqual([5]);
  await change();
  await settle();
  first.give(found(direct("b.py", 1)));
  await settle();
  await expectLink(undefined);
});

test("a cursor that moves drops the answer", async () => {
  const { asked } = await showNames({ 5: found(direct("b.py", 1)) });
  await press(3);
  await rest(5);
  await hold();
  await expectLink("line_5");
  await userEvent.keyboard("a");
  await expectLink(undefined);
  await release();
  await hold();
  await expect.poll(asked).toEqual([5, 5]);
  await expectLink("line_5");
});

test("an answer that comes after Command was let go shows with the next press", async () => {
  const { first, asked } = await showWaiting();
  await release();
  first.give(found(direct("b.py", 1)));
  await settle();
  await expectLink(undefined);
  await hold();
  await expectLink("line_5");
  expect(asked()).toEqual([5]);
});

test("a click before the answer jumps at once, by its own question", async () => {
  const first = later();
  let count = 0;
  const { asked } = await showNames({
    5: () => (count++ === 0 ? first.answer : found(direct("b.py", 100))),
  });
  await hold();
  await rest(5);
  await expect.poll(asked).toEqual([5]);
  await press(5);
  await expect.element(shownTab).toHaveAccessibleName("b.py");
  expect(asked()).toEqual([5, 5]);
});

const several = found(direct("a.py", 100), direct("b.py", 7));

test("a name with several declarations is a link to their list", async () => {
  const { asked } = await showNames({ 5: several });
  await hold();
  await rest(5);
  await expectLink("line_5");
  await press(5);
  await expect.element(choices).toBeVisible();
  expect(choices.getByRole("menuitem").elements()).toHaveLength(2);
  expect(asked()).toEqual([5]);
  await expectLink(undefined);
  // The list takes the pointer's place, so nothing below it is a link.
  passOver(20, command);
  await settle();
  expect(asked()).toEqual([5]);
});

test("a list that opens by itself takes the link away", async () => {
  const jump = later();
  await showNames({ 5: jump.answer, 9: found(direct("b.py", 1)) });
  await press(5);
  await userEvent.keyboard("{F12}");
  passOver(9, command);
  await settle();
  await hold();
  await rest(9);
  await expectLink("line_9");
  jump.give(several);
  await expect.element(choices).toBeVisible();
  await expectLink(undefined);
});

test.each<[string, ServerStatus[]]>([
  ["no server, as in a repository without trust", []],
  ["a loading server", [{ ...python, state: "loading" }]],
])("with %s a name is no link, and a click asks", async (_, servers) => {
  const { host, asked } = await showNames(
    { 5: found(direct("b.py", 100)) },
    { servers },
  );
  await hold();
  await rest(5);
  await settle();
  expect(asked()).toEqual([]);
  host.tell("servers.changed", [python]);
  await expectLink("line_5");
  host.tell("servers.changed", servers);
  await expectLink(undefined);
  await press(5);
  await expect.element(shownTab).toHaveAccessibleName("b.py");
});

test("a name in a library's file is a link", async () => {
  const { host, asked } = await showNames(
    { 1: found(direct("b.py", 100)) },
    {},
    {
      "files.read": () => ({
        ok: true,
        value: { kind: "text", text: "first = 1", highlight: true },
      }),
    },
  );
  await button("Libraries of shared").click();
  await row("alib 1.2.0").click();
  await row("alib").click();
  await row("__init__.py").click();
  const root = "/code/shared/.venv/lib/python3.13/site-packages";
  await expect
    .element(page.getByRole("textbox", { name: "Source of __init__.py" }))
    .toBeVisible();
  await hold();
  await page.getByText("first = 1").hover({ position: { x: 15, y: 10 } });
  await expectLink("first");
  expect(host.asked.at(-1)).toEqual([
    "navigation.declaration",
    at(`${root}/alib/__init__.py`, 1),
  ]);
  await page.getByText("first = 1").click({ position: { x: 15, y: 10 } });
  await expect.element(shownTab).toHaveAccessibleName("b.py");
  expect(asked()).toEqual([1]);
});

test("a name far along a very long line is a link", async () => {
  const { asked } = await showNames(
    { 1: found(direct("b.py", 100)) },
    { disk: { "a.py": "word ".repeat(20_000) } },
  );
  scroller().scrollLeft = 300_000;
  await settle();
  await hold();
  const position = { x: 200, y: 20 };
  await page.elementLocator(scroller()).hover({ position });
  await expectLink("word");
  await page.elementLocator(scroller()).click({ position });
  await expect.element(shownTab).toHaveAccessibleName("b.py");
  expect(asked()).toEqual([1]);
});

test("the key is Command on macOS, and Control elsewhere", async () => {
  const platform = vi.spyOn(navigator, "platform", "get");
  onTestFinished(() => platform.mockRestore());
  const { asked } = await showNames({ 5: found(direct("b.py", 100)) });
  const expectAsked = async (held: MouseEventInit, count: number) => {
    passOver(7, held);
    passOver(5, held);
    await settle();
    expect(asked()).toHaveLength(count);
  };
  platform.mockReturnValue("MacIntel");
  await expectAsked({ ctrlKey: true }, 0);
  await expectAsked({ ctrlKey: true, metaKey: true }, 0);
  await expectAsked({ metaKey: true }, 1);
  platform.mockReturnValue("Linux x86_64");
  await expectAsked({ metaKey: true }, 1);
  await expectAsked({ ctrlKey: true }, 2);
  await expectLink("line_5");
});

test("where the press selects, a press on a link opens it without asking again", async () => {
  const platform = vi.spyOn(navigator, "platform", "get");
  onTestFinished(() => platform.mockRestore());
  platform.mockReturnValue("Linux x86_64");
  const { asked } = await showNames({ 5: found(direct("b.py", 100)) });
  await press(3);
  await userEvent.dblClick(lineOf(3), { position: { x: 20, y: 10 } });
  passOver(5, { ctrlKey: true });
  await expectLink("line_5");
  const link = linkElement() as Element;
  const { left, top } = link.getBoundingClientRect();
  for (const type of ["mousedown", "mouseup", "click"]) {
    link.dispatchEvent(
      new MouseEvent(type, {
        clientX: left + 20,
        clientY: top + 10,
        ctrlKey: true,
        detail: 1,
        bubbles: true,
        cancelable: true,
      }),
    );
  }
  await expect.element(shownTab).toHaveAccessibleName("b.py");
  expect(asked()).toEqual([5]);
});

test.each(["light", "dark"])(
  "a link is underlined in the accent color, also selected, in %s",
  async (scheme) => {
    showIn(scheme);
    await showNames(
      { 1: found(direct("b.py", 1)) },
      { disk: { "a.py": "# note" } },
    );
    const line = page.elementLocator(
      document.querySelector(".cm-line") as Element,
    );
    const position = { x: 30, y: 10 };
    await line.click({ position });
    const place = () => {
      const range = document.createRange();
      range.selectNodeContents(line.element());
      return Array.from(range.getClientRects(), ({ top, bottom, right }) => [
        top,
        bottom,
        right,
      ]).at(-1);
    };
    const before = place();
    const accent = document.createElement("i");
    accent.style.color = "var(--accent-text)";
    document.body.append(accent);
    onTestFinished(() => accent.remove());
    const expectLook = async () => {
      await hold();
      await line.hover({ position });
      await expectLink("note");
      const link = linkElement() as Element;
      const parts = [link, ...link.querySelectorAll("*")];
      for (const part of parts) {
        expect(getComputedStyle(part).color).toBe(
          getComputedStyle(accent).color,
        );
      }
      const { cursor, textDecorationLine } = getComputedStyle(link);
      expect([cursor, textDecorationLine]).toEqual(["pointer", "underline"]);
      const ground = await groundOf(link);
      const layer = { backgroundColor: ground, opacity: "1" };
      const { color } = getComputedStyle(link);
      expect(contrastOn([layer], color)).toBeGreaterThanOrEqual(4.5);
      expect(place()).toEqual(before);
      return ground;
    };
    const plain = await expectLook();
    await userEvent.keyboard("a");
    await release();
    await page.getByRole("textbox").hover({ position: { x: 300, y: 200 } });
    expect(await expectLook()).not.toBe(plain);
  },
);

test("a closed source asks nothing more", async () => {
  const { asked } = await showNames({});
  passOver(5, command);
  (row("b.py").element() as HTMLElement).click();
  await expect.element(shownTab).toHaveAccessibleName("b.py");
  await settle();
  expect(asked()).toEqual([]);
});

test("a source that closes at the release of a button asks nothing", async () => {
  const { asked } = await showNames({});
  const release = new MouseEvent("mouseup", { ...inLine(5), ...command });
  lineOf(5).element().dispatchEvent(release);
  flushSync(() => (row("b.py").element() as HTMLElement).click());
  await expect.element(shownTab).toHaveAccessibleName("b.py");
  await settle();
  expect(asked()).toEqual([]);
});

test("a closed source stops listening for what drops a link", async () => {
  const { host } = await showNames({});
  const { on } = host;
  let listening = 0;
  vi.spyOn(host, "on").mockImplementation((event, listener) => {
    const stop = on(event, listener);
    listening++;
    return () => {
      listening--;
      stop();
    };
  });
  await row("b.py").click();
  await expect.element(shownTab).toHaveAccessibleName("b.py");
  await expect.poll(() => listening).toBe(3);
  await row("a.py").click();
  await expect.element(shownTab).toHaveAccessibleName("a.py");
  await expect.poll(() => listening).toBe(3);
});

test("a click beside the link asks for its own name", async () => {
  const { asked } = await showNames({
    5: found(direct("b.py", 100)),
    9: found(direct("b.py", 200)),
  });
  await hold();
  await rest(5);
  await expectLink("line_5");
  for (const type of ["mousedown", "click"]) {
    const event = new MouseEvent(type, { ...inLine(9), ...command });
    lineOf(9).element().dispatchEvent(event);
  }
  await expect.element(shownTab).toHaveAccessibleName("b.py");
  expect(asked()).toEqual([5, 9]);
});

const systems = [
  ["Command on macOS", "MacIntel"],
  ["Control elsewhere", "Linux x86_64"],
] as const;

/** Shows the names on a system, for the browser's own mouse. */
async function showForMouse(
  system: string,
  answers: Parameters<typeof showNames>[0] = {},
) {
  const platform = vi.spyOn(navigator, "platform", "get");
  onTestFinished(() => platform.mockRestore());
  platform.mockReturnValue(system);
  // The browser of a Mac makes no click of a press with Control.
  const key = system === "MacIntel" ? "metaKey" : "ctrlKey";
  const isHeld = vi.spyOn(MouseEvent.prototype, key, "get");
  onTestFinished(() => isHeld.mockRestore());
  const known = await showNames({
    5: found(direct("b.py", 100)),
    9: found(direct("b.py", 200)),
    ...answers,
  });
  isHeld.mockReturnValue(true);
  const send = (
    type: Parameters<typeof mouse>[0],
    at: number,
    { x = 20, buttons = 1 } = {},
  ) => {
    const line = lineOf(at).element();
    const middle = middleOf(line);
    const start = middle.x - line.getBoundingClientRect().width / 2;
    return mouse(type, { x: start + x, y: middle.y }, buttons);
  };
  return { ...known, send };
}

test.each(systems)(
  "a drag with %s shows no link and never jumps",
  async (_, system) => {
    const { asked, send } = await showForMouse(system);
    for (const [from, x] of [
      [9, 20],
      [7, 300],
    ] as const) {
      await send("mouseMoved", from, { x, buttons: 0 });
      await settle();
      const before = asked().length;
      await send("mousePressed", from, { x });
      await send("mouseMoved", 5, { x: 30 });
      await send("mouseMoved", 5);
      await settle();
      await expectLink(undefined);
      expect(asked()).toHaveLength(before);
      await send("mouseReleased", 5, { buttons: 0 });
      await settle();
      await expect.element(shownTab).toHaveAccessibleName("a.py");
      await expectLink("line_5");
    }
  },
);

test.each(systems)(
  "a press with %s whose pointer trembles on the name jumps",
  async (_, system) => {
    const { asked, send } = await showForMouse(system);
    await send("mouseMoved", 5, { buttons: 0 });
    await expectLink("line_5");
    await send("mousePressed", 5);
    await send("mouseMoved", 5, { x: 24 });
    await send("mouseMoved", 5, { x: 32 });
    await expectLink(undefined);
    await send("mouseReleased", 5, { x: 32, buttons: 0 });
    await expect.element(shownTab).toHaveAccessibleName("b.py");
    expect(asked()).toEqual([5]);
  },
);

test.each(systems)(
  "a press with %s jumps, also when its answer comes before the release",
  async (_, system) => {
    const answer = later();
    const { asked, send } = await showForMouse(system, { 5: answer.answer });
    await send("mouseMoved", 5, { buttons: 0 });
    await expect.poll(asked).toEqual([5]);
    await send("mousePressed", 5);
    answer.give(found(direct("b.py", 100)));
    await settle();
    expect(linkElement()).toBeNull();
    await send("mouseMoved", 5, { x: 32 });
    await send("mouseReleased", 5, { x: 32, buttons: 0 });
    await expect.element(shownTab).toHaveAccessibleName("b.py");
  },
);

test.each(systems)(
  "a drag that comes back to its name with %s jumps",
  async (_, system) => {
    const { send } = await showForMouse(system);
    await send("mouseMoved", 5, { buttons: 0 });
    await expectLink("line_5");
    await send("mousePressed", 5);
    await send("mouseMoved", 9);
    await settle();
    await expectLink(undefined);
    await send("mouseMoved", 5);
    await send("mouseReleased", 5, { buttons: 0 });
    await expect.element(shownTab).toHaveAccessibleName("b.py");
  },
);

test.each(systems)(
  "a press with %s on a link that is asked for again jumps by its own question",
  async (_, system) => {
    const again = later();
    const answers = [
      found(direct("b.py", 100)),
      again.answer,
      found(direct("b.py", 200)),
    ];
    let count = 0;
    const { host, asked, send } = await showForMouse(system, {
      5: () => answers[count++] as Answer,
    });
    await send("mouseMoved", 5, { buttons: 0 });
    await expectLink("line_5");
    tellChanged(host, "b.py");
    await expect.poll(asked).toEqual([5, 5]);
    await expectLink("line_5");
    await send("mousePressed", 5);
    tellChanged(host, "b.py");
    await send("mouseReleased", 5, { buttons: 0 });
    await expect.element(shownTab).toHaveAccessibleName("b.py");
    focusSource();
    await expect.poll(cursorLine).toBe("line_200 = 200");
    expect(asked()).toEqual([5, 5, 5]);
  },
);
