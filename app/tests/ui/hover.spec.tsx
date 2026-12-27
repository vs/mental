import { expect, onTestFinished, test, vi } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";
import type { Found, Reply, ServerStatus } from "../../host/contract.ts";
import { showIn, textsInSight } from "../support/contrast.ts";
import {
  type LiveAnswers,
  type RecordedHost,
  shared,
} from "../support/recorded-host.ts";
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
  lineOf,
  lines,
  middleOf,
  mouse,
  rest,
  scrollToLine,
  scroller,
} from "../support/source.ts";

type Answer = Reply<string | null> | Promise<Reply<string | null>>;

const signature = (value: string): Answer => ({ ok: true, value });
const tip = page.getByRole("tooltip");

const python: ServerStatus = {
  repository: shared.id,
  language: "python",
  state: "ready",
  problem: null,
};

/** Shows `a.py`, whose server is ready, with these answers by line. */
async function showNames(
  answers: Record<number, Answer>,
  { disk = {}, server = python }: { disk?: Disk; server?: ServerStatus } = {},
  others: Partial<LiveAnswers> = {},
) {
  const whole = { "a.py": fileOf(lines(1, 400)), "b.py": "other = 1", ...disk };
  const host = await showFiles(whole, {
    "navigation.hover": ({ line }) =>
      answers[line + 1] ?? { ok: true, value: null },
    ...others,
  });
  host.tell("servers.changed", [server]);
  await row("b.py").dblClick();
  await row("a.py").dblClick();
  await expect.element(page.getByRole("textbox")).toBeVisible();
  return { host, disk: whole };
}

const hovers = (host: RecordedHost) =>
  host.asked.filter(([name]) => name === "navigation.hover");
/** The hover would have asked by then. */
const PAST_REST_MS = 350;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const questionAtLine5 = [
  "navigation.hover",
  { repository: shared.id, path: "a.py", line: 4, column: 0 },
];

function held() {
  const { promise, resolve } = Promise.withResolvers<Reply<string | null>>();
  return {
    answer: promise,
    give: (text: string) => resolve({ ok: true, value: text }),
  };
}

test("a signature shows once the pointer rests for 300 ms", async () => {
  const { host } = await showNames({ 5: signature("line_5: int") });
  const started = performance.now();
  await rest(5);
  await expect.poll(() => hovers(host), { interval: 5 }).toHaveLength(1);
  expect(performance.now() - started).toBeGreaterThanOrEqual(290);
  await expect.element(tip).toHaveTextContent("line_5: int");
  expect(hovers(host)).toEqual([questionAtLine5]);
  const name = lineOf(5).element().getBoundingClientRect();
  const distance = () => {
    const { top, bottom } = tip.element().getBoundingClientRect();
    return Math.min(Math.abs(top - name.bottom), Math.abs(bottom - name.top));
  };
  await expect.poll(distance).toBeLessThan(12);
});

/** Playwright can take longer than a rest for each move of the real pointer. */
function passOver(at: number): void {
  const name = lineOf(at).element();
  const { left, top } = name.getBoundingClientRect();
  const position = { clientX: left + 20, clientY: top + 10 };
  name.dispatchEvent(
    new MouseEvent("mousemove", { bubbles: true, ...position }),
  );
}

test("a pointer that only passes asks nothing", async () => {
  const { host } = await showNames({});
  for (const at of [5, 6, 7, 8, 9]) {
    passOver(at);
    await pause(20);
  }
  const editor = scroller().closest(".cm-editor");
  editor?.dispatchEvent(new MouseEvent("mouseleave"));
  await pause(PAST_REST_MS);
  expect(hovers(host)).toEqual([]);
});

test.each([
  ["after a name", 34],
  ["on a sign", 43],
  ["after the end of its line", 300],
])("a pointer %s asks nothing", async (_, x) => {
  const { host } = await showNames({}, { disk: { "a.py": "name = 1\n" } });
  await page.getByText("name = 1").hover({ position: { x, y: 10 } });
  await pause(PAST_REST_MS);
  expect(hovers(host)).toEqual([]);
});

test.each<[string, (at: number) => Promise<unknown>]>([
  ["Escape", () => userEvent.keyboard("{Escape}")],
  ["a shortcut", () => userEvent.keyboard("{ControlOrMeta>}f{/ControlOrMeta}")],
  ["Command-C elsewhere", async () => pressCopy()],
  ["leaving the source", () => button("shared").first().hover()],
  ["leaving the name", () => rest(20, 300)],
  ["scrolling", async () => scroller().scrollBy({ top: 21 })],
  [
    "a press",
    (at) => lineOf(at).click({ position: { x: 20, y: 10 }, scroll: "none" }),
  ],
  [
    "another tab",
    async () =>
      (page.getByRole("tab").first().element() as HTMLElement).focus(),
  ],
])("%s closes it, and drops an answer on its way", async (_, end) => {
  const later = held();
  const { host } = await showNames({
    5: signature("line_5: int"),
    7: later.answer,
  });
  await rest(5);
  await expect.element(tip).toBeVisible();
  await end(5);
  await expect.element(tip).not.toBeInTheDocument();

  await page.getByRole("tab", { name: "a.py" }).click();
  await expect.element(lineOf(7)).toBeVisible();
  await rest(7);
  await expect.poll(() => hovers(host)).toHaveLength(2);
  await end(7);
  later.give("line_7: too late");
  await pause(200);
  await expect.element(tip).not.toBeInTheDocument();
});

const several: Reply<Found[]> = {
  ok: true,
  value: [30, 31].map((at) => ({
    place: { repository: shared.id, path: "a.py", line: at, column: 0 },
    installedCopy: null,
    problem: null,
  })),
};
const menu = page.getByRole("menu");

test.each<[string, () => Promise<unknown>]>([
  [
    "a name's menu",
    () =>
      lineOf(5).click({
        button: "right",
        position: { x: 20, y: 10 },
        scroll: "none",
      }),
  ],
  [
    "a list of declarations",
    () => putCursor(5).then(() => userEvent.keyboard("{F12}")),
  ],
])("a hover beside %s asks nothing until it is closed", async (_, open) => {
  const { host } = await showNames(
    { 20: signature("line_20: int") },
    {},
    { "navigation.declaration": () => several },
  );
  await open();
  await expect.element(menu).toBeVisible();
  await rest(20);
  await pause(PAST_REST_MS);
  expect(hovers(host)).toEqual([]);
  await userEvent.keyboard("{Escape}");
  await expect.element(menu).not.toBeInTheDocument();
  await rest(20, 25);
  await expect.element(tip).toHaveTextContent("line_20: int");
});

test("a list of declarations that comes late takes the place of a hover", async () => {
  const jump = Promise.withResolvers<Reply<Found[]>>();
  const { host } = await showNames(
    { 7: signature("line_7: int") },
    {},
    { "navigation.declaration": () => jump.promise },
  );
  await putCursor(5);
  await userEvent.keyboard("{F12}");
  await rest(7);
  await expect.element(tip).toHaveTextContent("line_7: int");
  jump.resolve(several);
  await expect.element(menu).toBeVisible();
  await expect.element(tip).not.toBeInTheDocument();
  expect(hovers(host)).toHaveLength(1);
});

test("an answer that a menu overtakes doesn't show", async () => {
  const jump = Promise.withResolvers<Reply<Found[]>>();
  const later = held();
  const { host } = await showNames(
    { 20: later.answer },
    {},
    { "navigation.declaration": () => jump.promise },
  );
  await putCursor(5);
  await userEvent.keyboard("{F12}");
  await rest(20);
  await expect.poll(() => hovers(host)).toHaveLength(1);
  jump.resolve(several);
  await expect.element(menu).toBeVisible();
  later.give("line_20: int");
  await pause(200);
  await expect.element(tip).not.toBeInTheDocument();
});

test("an old answer doesn't show at a new place", async () => {
  const later = held();
  const { host } = await showNames({
    5: later.answer,
    7: signature("line_7: int"),
  });
  await rest(5);
  await expect.poll(() => hovers(host)).toHaveLength(1);
  await rest(7);
  await expect.element(tip).toHaveTextContent("line_7: int");
  later.give("line_5: int");
  await pause(200);
  await expect.element(tip).toHaveTextContent("line_7: int");
});

test.each<[string, () => Promise<unknown>]>([
  ["the pointer", () => rest(5)],
  ["⌘I", () => putCursor(5).then(askByKey)],
])(
  "an answer to %s about text that has changed since doesn't show",
  async (_, ask) => {
    const later = held();
    const hover = vi
      .fn<() => Answer>(() => ({ ok: true, value: null }))
      .mockReturnValueOnce(later.answer);
    const { host, disk } = await showNames(
      {},
      {},
      { "navigation.hover": hover },
    );
    await ask();
    await expect.poll(() => hovers(host)).toHaveLength(1);
    disk["a.py"] = fileOf(["above = 1"], lines(1, 400));
    tellChanged(host, "a.py");
    await expect.element(page.getByText("above = 1")).toBeVisible();
    later.give("line_5: int");
    await pause(200);
    await expect.element(tip).not.toBeInTheDocument();
  },
);

test("the answer is text, whatever it holds", async () => {
  const markup = "<img src=x onerror=\"document.title='run'\"><b>bold</b>";
  await showNames({ 5: signature(`${markup}\n  second`) });
  await rest(5);
  await expect.element(tip).toBeVisible();
  expect(tip.element().textContent).toBe(`${markup}\n  second`);
  expect(tip.element().querySelector("img, b")).toBeNull();
  expect(document.title).not.toBe("run");
});

test("a signature leaves the tabs and what is above the source in sight", async () => {
  await showNames({ 1: signature("line_1: int"), 2: signature("line_2: int") });
  for (const at of [1, 2]) {
    await rest(at);
    await expect.element(tip).toHaveTextContent(`line_${at}: int`);
    await expectTipInSource();
    expect(tip.element().getBoundingClientRect().top).toBeGreaterThan(
      middleOf(lineOf(at).element()).y,
    );
    await userEvent.keyboard("{Escape}");
  }
});

function onSystem(name: string) {
  const platform = vi.spyOn(navigator, "platform", "get");
  onTestFinished(() => platform.mockRestore());
  return platform.mockReturnValue(name);
}

/** Presses a shortcut without touching the clipboard of this computer. */
function pressCopy(key = "c", held: KeyboardEventInit = { metaKey: true }) {
  const press = { key, ...held, bubbles: true };
  document.body.dispatchEvent(new KeyboardEvent("keydown", press));
}

test("the text of a signature can be selected and copied", async () => {
  const platform = onSystem("MacIntel");
  await showNames({ 5: signature("line_5: int") });
  await rest(5);
  await expectTipInSource();
  const { x, y } = middleOf(tip.element());
  await mouse("mousePressed", { x: x - 20, y });
  await mouse("mouseMoved", { x: x + 10, y });
  await mouse("mouseMoved", { x: x + 20, y });
  await mouse("mouseReleased", { x: x + 20, y });
  expect("line_5: int").toContain(String(getSelection()));
  expect(String(getSelection())).not.toBe("");
  for (const key of ["Shift", "Control", "Alt", "Meta", "CapsLock"]) {
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true }),
    );
  }
  pressCopy();
  pressCopy("C");
  platform.mockReturnValue("Linux x86_64");
  pressCopy("c", { ctrlKey: true });
  await pause(100);
  await expect.element(tip).toBeVisible();
  pressCopy("x", { ctrlKey: true });
  await expect.element(tip).not.toBeInTheDocument();
});

test.each([
  ["Control-C on macOS", "MacIntel", { ctrlKey: true }],
  ["the Super key with C elsewhere", "Linux x86_64", { metaKey: true }],
])("%s copies nothing, and closes the signature", async (_, name, held) => {
  onSystem(name);
  await showNames({ 5: signature("line_5: int") });
  await rest(5);
  await expect.element(tip).toBeVisible();
  getSelection()?.selectAllChildren(tip.element());
  pressCopy("c", held);
  await expect.element(tip).not.toBeInTheDocument();
});

test.each([
  ["window", 1280, 800],
  ["small window", 640, 360],
])(
  "a long signature stays inside the source in a %s, and can be scrolled",
  async (_, width, height) => {
    await page.viewport(width, height);
    const wide = `${"a_long_type_name".repeat(40)}\n`.repeat(60);
    await showNames({ 2: signature(wide), 9: signature(wide) });
    for (const at of [2, 9]) {
      await rest(at);
      await expect.element(tip).toBeVisible();
      await expectTipInSource();
      const text = tip.element();
      expect(text.scrollWidth).toBe(text.clientWidth);
      expect(text.scrollHeight).toBeGreaterThan(text.clientHeight);
      await tip.hover();
      await cdp().send("Input.dispatchMouseEvent", {
        type: "mouseWheel",
        ...middleOf(text),
        deltaX: 0,
        deltaY: 60,
      });
      await expect.poll(() => text.scrollTop).toBeGreaterThan(0);
      await expect.element(tip).toBeVisible();
      await userEvent.keyboard("{Escape}");
      await expect.element(tip).not.toBeInTheDocument();
    }
  },
);

/** CodeMirror adds a tooltip out of sight and places it in the next frame. */
async function expectTipInSource() {
  const around = scroller().getBoundingClientRect();
  await vi.waitFor(() => {
    const box = tip.element().getBoundingClientRect();
    expect(box.left).toBeGreaterThanOrEqual(around.left);
    expect(box.top).toBeGreaterThanOrEqual(around.top);
    expect(box.right).toBeLessThanOrEqual(around.right);
    expect(box.bottom).toBeLessThanOrEqual(around.bottom);
  });
}

test.each([
  ["loads", { ...python, state: "loading" as const }],
  ["has stopped", { ...python, state: "stopped" as const }],
  ["is another one's", { ...python, language: "rust" as const }],
  ["is of another folder", { ...python, repository: crypto.randomUUID() }],
])("nothing is asked while the server %s", async (_, server) => {
  const { host } = await showNames({ 5: signature("x") }, { server });
  await rest(5);
  await pause(PAST_REST_MS);
  expect(hovers(host)).toEqual([]);
  host.tell("servers.changed", [python]);
  await rest(6);
  await rest(5);
  await expect.element(tip).toBeVisible();
});

test.each<[string, Answer | (() => never)]>([
  ["none", { ok: true, value: null }],
  [
    "a failure",
    { ok: false, error: { category: "unavailable", message: "Late." } },
  ],
  [
    "no reply",
    () => {
      throw new Error("gone");
    },
  ],
])("a hover that gets %s shows nothing", async (_, answer) => {
  const { host } = await showNames(
    {},
    {},
    {
      "navigation.hover": () =>
        typeof answer === "function" ? answer() : answer,
    },
  );
  await rest(5);
  await expect.poll(() => hovers(host)).toHaveLength(1);
  await pause(200);
  await expect.element(tip).not.toBeInTheDocument();
  await expect.element(panel.getByRole("alert")).not.toBeInTheDocument();
});

test("a file that is no source of a known language has no hover", async () => {
  const { host } = await showNames({}, { disk: { "c.txt": "name here" } });
  await row("c.txt").click();
  await expect.element(shownTab).toHaveAccessibleName("c.txt");
  await page.getByText("name here").hover({ position: { x: 10, y: 10 } });
  await pause(PAST_REST_MS);
  expect(hovers(host)).toEqual([]);
});

test.each(["light", "dark"])(
  "a signature can be read in %s",
  async (scheme) => {
    await showIn(scheme);
    await showNames({ 5: signature("line_5: int") });
    await rest(5);
    await expect.element(tip).toBeVisible();
    const shown = textsInSight().find(({ text }) => text === "line_5: int");
    expect(shown?.contrast).toBeGreaterThanOrEqual(4.5);
  },
);

const askByKey = () => userEvent.keyboard("{ControlOrMeta>}i{/ControlOrMeta}");

/** Puts the cursor on a line's name, and the pointer away from the source. */
async function putCursor(at: number) {
  await lineOf(at).click({ position: { x: 20, y: 10 }, scroll: "none" });
  await button("shared").first().hover();
}

/** What a screen reader is told, from now on. */
function listen(): string[] {
  const said: string[] = [];
  const live = document.querySelector(".cm-announced") as HTMLElement;
  expect(live).toHaveAttribute("aria-live", "polite");
  const hearing = new MutationObserver(() => {
    if (live.textContent?.trim()) said.push(live.textContent);
  });
  hearing.observe(live, { childList: true });
  onTestFinished(() => hearing.disconnect());
  return said;
}

test("⌘I shows the signature of the name at the cursor, and reads it out", async () => {
  const { host } = await showNames({ 5: signature("line_5: int") });
  await putCursor(5);
  const said = listen();
  await askByKey();
  await expect.element(tip).toHaveTextContent("line_5: int");
  expect(hovers(host)).toEqual([questionAtLine5]);
  expect(said).toEqual(["line_5: int"]);
  await expectTipInSource();
  await userEvent.keyboard("{Escape}");
  await expect.element(tip).not.toBeInTheDocument();
  await expect.element(page.getByRole("textbox")).toHaveFocus();
});

test("⌘I shows it also when the cursor is out of sight", async () => {
  await showNames({ 5: signature("line_5: int") });
  await putCursor(5);
  await scrollToLine(300);
  await askByKey();
  await expect.element(lineOf(5)).toBeInViewport();
  await pause(200);
  await expect.element(tip).toHaveTextContent("line_5: int");
  await expectTipInSource();
  scroller().scrollBy({ top: 21 });
  await expect.element(tip).not.toBeInTheDocument();
});

test("a signature asked for by key stays while the pointer moves", async () => {
  await page.viewport(1280, 800);
  const later = held();
  const { host } = await showNames({
    5: later.answer,
    9: signature("line_9: int"),
  });
  await putCursor(5);
  await askByKey();
  await expect.poll(() => hovers(host)).toHaveLength(1);
  await rest(9);
  await pause(PAST_REST_MS);
  later.give("line_5: int");
  await expect.element(tip).toHaveTextContent("line_5: int");
  await rest(10);
  await rest(9);
  await pause(PAST_REST_MS);
  await button("shared").first().hover();
  await expect.element(tip).toHaveTextContent("line_5: int");
  expect(hovers(host)).toHaveLength(1);
  await userEvent.keyboard("{Escape}");
  await rest(9);
  await expect.element(tip).toHaveTextContent("line_9: int");
});

test.each<[string, () => unknown]>([
  ["Escape", () => userEvent.keyboard("{Escape}")],
  ["the cursor's move", () => userEvent.keyboard("{ArrowRight}")],
  ["scrolling", () => scroller().scrollBy({ top: 21 })],
  ["a press elsewhere", () => page.getByRole("tab", { name: "a.py" }).click()],
])(
  "%s closes a signature asked for by key, and drops an answer on its way",
  async (_, end) => {
    const later = held();
    const { host } = await showNames({ 5: later.answer });
    await putCursor(5);
    const said = listen();
    await askByKey();
    await expect.poll(() => hovers(host)).toHaveLength(1);
    await end();
    await pause(50);
    later.give("line_5: too late");
    await pause(200);
    await expect.element(tip).not.toBeInTheDocument();
    expect(said).toEqual([]);

    await putCursor(6);
    await askByKey();
    await expect.element(tip).toBeVisible();
    await end();
    await expect.element(tip).not.toBeInTheDocument();
  },
);

test.each<[string, Answer, string]>([
  [
    "has no signature",
    { ok: true, value: null },
    "No signature found for line_5.",
  ],
  [
    "gets a failure",
    { ok: false, error: { category: "unavailable", message: "Late." } },
    "Late.",
  ],
])("⌘I says so when the name %s", async (_, answer, words) => {
  await showNames({ 5: answer });
  await putCursor(5);
  const said = listen();
  await askByKey();
  await expect.element(tip).toHaveTextContent(words);
  expect(said).toEqual([words]);
});

test.each([
  ["⌘I", "MacIntel"],
  ["Ctrl+I", "Linux x86_64"],
])("%s says that there is no name at the cursor", async (keys, system) => {
  const { host } = await showNames({}, { disk: { "a.py": "= 1" } });
  await page.getByText("= 1").click({ position: { x: 3, y: 10 } });
  onSystem(system);
  document.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "i",
      keyCode: 73,
      metaKey: keys === "⌘I",
      ctrlKey: keys === "Ctrl+I",
      bubbles: true,
    }),
  );
  await expect
    .element(tip)
    .toHaveTextContent(
      `There is no name at the cursor. Put the cursor on a name, then press ${keys} to see its signature.`,
    );
  expect(hovers(host)).toEqual([]);
});

test("⌘I says that the server is still loading", async () => {
  const server = { ...python, state: "loading" as const };
  const { host } = await showNames({ 5: signature("line_5: int") }, { server });
  await putCursor(5);
  await askByKey();
  await expect
    .element(tip)
    .toHaveTextContent(
      "The language server for Python is still loading. Try again in a moment.",
    );
  expect(hovers(host)).toEqual([]);
  host.tell("servers.changed", [python]);
  await askByKey();
  await expect.element(tip).toHaveTextContent("line_5: int");
});

test("⌘I asks also when the server stopped, to say why there is none", async () => {
  const server = { ...python, state: "stopped" as const };
  await showNames({ 5: signature("line_5: int") }, { server });
  await putCursor(5);
  await askByKey();
  await expect.element(tip).toHaveTextContent("line_5: int");
});

test.each(["light", "dark"])(
  "what ⌘I says can be read in %s",
  async (scheme) => {
    await showIn(scheme);
    await showNames({});
    await putCursor(5);
    await askByKey();
    await expectTipInSource();
    const words = "No signature found for line_5.";
    const shown = textsInSight().find(({ text }) => text === words);
    expect(shown?.contrast).toBeGreaterThanOrEqual(4.5);
  },
);

test("the arrow keys scroll a long signature asked for by key", async () => {
  const long = "a line of it\n".repeat(100);
  await showNames({ 5: signature(long) });
  await putCursor(5);
  await askByKey();
  await expectTipInSource();
  const box = tip.element();
  await userEvent.keyboard("{ArrowDown}{ArrowDown}");
  const reached = box.scrollTop;
  expect(reached).toBeGreaterThan(0);
  await userEvent.keyboard("{ArrowUp}");
  expect(box.scrollTop).toBeLessThan(reached);
  box.scrollTop = box.scrollHeight;
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(tip).toBeVisible();
  await expect.poll(cursorLine).toBe("line_5 = 5");
  await userEvent.keyboard("{Shift>}{ArrowDown}{/Shift}");
  await expect.element(tip).not.toBeInTheDocument();
});

test.each([
  ["Down closes a short signature", "{ArrowDown}", "line_5: int", 6],
  ["Up closes a short signature", "{ArrowUp}", "line_5: int", 4],
  [
    "Right closes a long signature",
    "{ArrowRight}",
    "a line of it\n".repeat(100),
    5,
  ],
])("%s asked for by key", async (_, key, text, cursor) => {
  await showNames({ 5: signature(text) });
  await putCursor(5);
  await askByKey();
  await expect.element(tip).toBeVisible();
  await userEvent.keyboard(key);
  await expect.element(tip).not.toBeInTheDocument();
  await expect.poll(cursorLine).toBe(`line_${cursor} = ${cursor}`);
});

test("Escape closes a signature, and only the next one the search", async () => {
  await showNames({ 5: signature("line_5: int") });
  await putCursor(5);
  await userEvent.keyboard("{ControlOrMeta>}f{/ControlOrMeta}");
  const search = page.getByPlaceholder("Find", { exact: true });
  await expect.element(search).toBeVisible();
  await putCursor(5);
  await askByKey();
  await expect.element(tip).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(tip).not.toBeInTheDocument();
  await expect.element(search).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(search).not.toBeInTheDocument();
});

test("⌘I that is held asks once", async () => {
  const system = vi.spyOn(navigator, "platform", "get");
  system.mockReturnValue("MacIntel");
  onTestFinished(() => system.mockRestore());
  const later = held();
  const { host } = await showNames({ 5: later.answer });
  await putCursor(5);
  const source = page.getByRole("textbox").element();
  const press = (repeat: boolean) =>
    source.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "i",
        keyCode: 73,
        metaKey: true,
        bubbles: true,
        cancelable: true,
        repeat,
      }),
    );
  press(false);
  for (let count = 0; count < 5; count += 1) expect(press(true)).toBe(false);
  later.give("line_5: int");
  await expect.element(tip).toHaveTextContent("line_5: int");
  press(true);
  await pause(100);
  await expect.element(tip).toBeVisible();
  expect(hovers(host)).toHaveLength(1);
});

test("a jump that lands in the same file closes a signature asked for by key", async () => {
  const { promise, resolve } = Promise.withResolvers<Reply<Found[]>>();
  const place = { repository: shared.id, path: "a.py", line: 8, column: 0 };
  const declared = { place, installedCopy: null, problem: null };
  await showNames(
    { 5: signature("line_5: int") },
    {},
    { "navigation.declaration": () => promise },
  );
  await putCursor(5);
  await userEvent.keyboard("{F12}");
  await askByKey();
  await expect.element(tip).toBeVisible();
  resolve({ ok: true, value: [declared] });
  await expect.poll(cursorLine).toBe("line_9 = 9");
  expect(scroller().scrollTop).toBe(0);
  await expect.element(tip).not.toBeInTheDocument();
});
