import { expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import type {
  HostError,
  OpenFile,
  Params,
  Reply,
  Repository,
  SavedPlace,
  SavedTab,
  ViewState,
  Workspace,
} from "../../host/contract.ts";
import {
  type LiveAnswers,
  missingSvcLive,
  services,
  shared,
  tools,
} from "../support/recorded-host.ts";
import {
  button,
  type Disk,
  panel,
  row,
  showApp,
  shownTab,
  tab,
} from "../support/shown-files.tsx";
import {
  ABOVE_FIRST_LINE,
  clickInPlace,
  fileOf,
  firstVisibleLine,
  LINE_HEIGHT,
  lineOf,
  lines,
  scroller,
  selection,
} from "../support/source.ts";
import { closedSidebar, openTree, stateOf } from "../support/view-state.ts";
import { switchable, workspaceList } from "../support/workspace-list.ts";

const core: Repository = {
  ...shared,
  id: "6f0f2f0e-55a5-4c0e-9a55-0f7e35a1c006",
  name: "core",
  path: "/code/core",
};
const both: Workspace[] = [
  { ...services, repositories: [shared] },
  { ...tools, repositories: [core] },
];
const long = fileOf(lines(1, 400));
const disk: Disk = {
  "a.py": long,
  "b.py": long,
  "c.py": long,
  "lib.rs": long,
};

const names = () =>
  page
    .getByRole("tab")
    .elements()
    .map(({ textContent }) => textContent);
const BACK = "{Control>}-{/Control}";
const nothingOpen = page.getByRole("heading", { name: "No file is open" });
/** What the page says of the files that were open. */
const said = () =>
  page
    .getByRole("main")
    .getByRole("alert")
    .elements()
    .map(({ textContent }) => textContent)
    .join("");
const topOf = (line: number) => ABOVE_FIRST_LINE + (line - 1) * LINE_HEIGHT;

const placeAt = (path: string, line: number): SavedPlace => ({
  repository: shared.id,
  path,
  line: line - 1,
  column: 0,
  scrollTop: topOf(line),
});
const tabAt = (path: string, line: number): SavedTab => ({
  ...placeAt(path, line),
  lasting: true,
});

interface Restart {
  states?: Record<string, ViewState>;
  files?: Disk;
  answers?: Partial<LiveAnswers>;
}

/** Shows the app as after a start, and collects what it asks for unpressed. */
function restart({ states = {}, files = disk, answers = {} }: Restart) {
  const read: string[] = [];
  const kept: Params<"servers.keep">["servers"][] = [];
  const saved: Params<"view.save">[] = [];
  const host = showApp({
    ...switchable(both),
    "view.read": ({ workspace }) => ({
      ok: true,
      value: states[workspace] ?? null,
    }),
    "view.save": (asked) => {
      saved.push(asked);
      return { ok: true, value: undefined };
    },
    "servers.keep": ({ servers }) => {
      kept.push(servers);
      return { ok: true, value: undefined };
    },
    "files.read": ({ path }) => {
      read.push(path);
      return textOf(files, path);
    },
    "files.list": () => ({ ok: true, value: Object.keys(files) }),
    ...answers,
  });
  return { host, read, kept, saved };
}

function textOf(files: Disk, path: string): Reply<never> {
  const held = files[path];
  const value =
    typeof held === "string"
      ? { kind: "text", text: held, highlight: true }
      : (held ?? { kind: "deleted" });
  return { ok: true, value: value as never };
}

async function switchTo(from: string, to: string) {
  await button(`Workspace: ${from}`).click();
  await page.getByRole("menuitemradio", { name: new RegExp(`^${to}`) }).click();
}

/** Longer than a change waits before it is saved. */
const saveIsOver = () => new Promise((resolve) => setTimeout(resolve, 1_000));

const threeTabs: ViewState = {
  ...stateOf([]),
  tabs: [
    tabAt("c.py", 50),
    {
      ...tabAt("a.py", 100),
      line: 101,
      column: 4,
      anchor: { line: 100, column: 0 },
    },
    { ...tabAt("b.py", 200), lasting: false },
  ],
  active: 1,
  history: {
    places: [placeAt("b.py", 300), placeAt("a.py", 100), placeAt("c.py", 60)],
    at: 1,
  },
};

test("restores the tabs of a workspace", async () => {
  const inTools: ViewState = {
    ...stateOf([
      { ...tabAt("lib.rs", 20), repository: core.id },
      { ...tabAt("b.py", 30), repository: core.id, lasting: false },
    ]),
    active: 1,
  };
  const { read, kept } = restart({
    states: { [services.id]: threeTabs, [tools.id]: inTools },
  });
  await expect.poll(names).toEqual(["c.py", "a.py", "b.py"]);
  await expect.element(shownTab).toHaveAccessibleName("a.py");
  await expect.element(tab("a.py")).not.toHaveClass("temporary");
  await expect.element(tab("b.py")).toHaveClass("temporary");
  await expect.poll(firstVisibleLine).toBe("line_100 = 100");
  expect(selection()).toEqual({
    text: "line_101 = 101\nline",
    endsAtStart: false,
  });
  expect(read).toEqual(["a.py"]);
  expect(said()).toBe("");

  await button("Back").click();
  await expect.element(shownTab).toHaveAccessibleName("b.py");
  await expect.poll(firstVisibleLine).toBe("line_300 = 300");
  expect(read).toEqual(["a.py", "b.py"]);
  await button("Forward").click();
  await expect.poll(firstVisibleLine).toBe("line_100 = 100");
  await button("Forward").click();
  await expect.element(shownTab).toHaveAccessibleName("c.py");
  await expect.poll(firstVisibleLine).toBe("line_60 = 60");
  await expect.element(button("Forward")).toBeDisabled();

  await switchTo("Services", "Tools");
  await expect.poll(names).toEqual(["lib.rs", "b.py"]);
  await expect.poll(firstVisibleLine).toBe("line_30 = 30");
  await expect.element(tab("b.py")).toHaveClass("temporary");
  await expect
    .poll(() => kept.at(-1))
    .toEqual([{ repository: core.id, language: "python" }]);
  expect(read).toEqual(["a.py", "b.py", "c.py", "b.py"]);
  await switchTo("Tools", "Services");
  await expect.poll(names).toEqual(["c.py", "a.py", "b.py"]);
  await expect.poll(firstVisibleLine).toBe("line_60 = 60");
});

test("a restored tab is read and gets its server once it is shown", async () => {
  const trusted = { ...shared, languages: ["python", "rust"], trusted: true };
  const { read, kept } = restart({
    states: {
      [services.id]: stateOf([tabAt("a.py", 5), tabAt("lib.rs", 9)]),
    },
    answers: switchable([
      { ...services, repositories: [trusted as Repository] },
    ]),
  });
  const python = { repository: shared.id, language: "python" };
  await expect.poll(() => kept.at(-1)).toEqual([python]);
  expect(read).toEqual(["a.py"]);
  await tab("lib.rs").click();
  await expect.poll(firstVisibleLine).toBe("line_9 = 9");
  await expect
    .poll(() => kept.at(-1))
    .toEqual([python, { repository: shared.id, language: "rust" }]);
  expect(
    kept.flat().filter(({ language }) => language === "rust"),
  ).toHaveLength(1);
  expect(read).toEqual(["a.py", "lib.rs"]);
});

test("a restored tab that isn't shown is read when it is kept or its neighbor closes", async () => {
  const { host, read } = restart({
    states: {
      [services.id]: stateOf([
        tabAt("a.py", 1),
        tabAt("b.py", 7),
        { ...tabAt("c.py", 8), lasting: false },
      ]),
    },
  });
  await expect.poll(firstVisibleLine).toBe("line_1 = 1");
  host.tell("files.changed", { repository: shared.id, paths: [""] });
  await expect.poll(() => read).toEqual(["a.py", "a.py"]);
  await button("Close a.py").click();
  await expect.poll(firstVisibleLine).toBe("line_7 = 7");
  expect(read.slice(2)).toEqual(["b.py"]);
  await tab("c.py").dblClick();
  await expect.poll(firstVisibleLine).toBe("line_8 = 8");
  await expect.element(tab("c.py")).not.toHaveClass("temporary");
  expect(read.slice(3)).toEqual(["c.py"]);
});

test("no tab was left open, and nothing is said of it", async () => {
  const { saved } = restart({
    states: { [services.id]: stateOf([]) },
  });
  await expect.element(nothingOpen).toBeVisible();
  expect(said()).toBe("");
  await saveIsOver();
  expect(saved).toEqual([]);
});

test("what changes is saved within a second, with no text of a file", async () => {
  const { saved } = restart({});
  await button("shared").click();
  await row("a.py").dblClick();
  await expect.element(panel).toMatchTextContent("line_1 = 1");
  await row("b.py").click();
  await expect.element(shownTab).toHaveAccessibleName("b.py");
  await expect.poll(() => saved.length).toBeGreaterThan(0);
  await expect
    .poll(() => saved.at(-1))
    .toMatchObject({
      workspace: services.id,
      state: {
        tabs: [
          { path: "a.py", lasting: true },
          { path: "b.py", lasting: false },
        ],
        active: 1,
      },
    });
  const before = saved.length;
  await lineOf(3).click({ scroll: "none", position: { x: 2, y: 10 } });
  await expect
    .poll(() => saved.at(-1)?.state.tabs[1], { timeout: 1_000 })
    .toMatchObject({ line: 2 });
  scroller().scrollTop = topOf(100);
  await expect
    .poll(() => saved.at(-1)?.state.tabs[1]?.scrollTop, { timeout: 1_000 })
    .toBeCloseTo(topOf(100), 0);
  expect(saved.length).toBeLessThanOrEqual(before + 4);
  expect(JSON.stringify(saved)).not.toContain("line_");
});

test("a switch and the end of the page save at once, each in its workspace", async () => {
  const { saved } = restart({});
  await button("shared").click();
  await row("a.py").dblClick();
  await expect.element(shownTab).toHaveAccessibleName("a.py");
  await switchTo("Services", "Tools");
  await expect.element(nothingOpen).toBeVisible();
  const last = (workspace: string) =>
    saved.findLast((each) => each.workspace === workspace)?.state;
  expect(last(services.id)?.tabs).toMatchObject([{ path: "a.py" }]);
  await button("core").click();
  await row("b.py").dblClick();
  await expect.element(shownTab).toHaveAccessibleName("b.py");
  window.dispatchEvent(new PageTransitionEvent("pagehide"));
  expect(last(tools.id)?.tabs).toMatchObject([
    { path: "b.py", repository: core.id },
  ]);
  expect(last(services.id)?.tabs).toMatchObject([{ path: "a.py" }]);
  const { length } = saved;
  window.dispatchEvent(new PageTransitionEvent("pagehide"));
  expect(saved).toHaveLength(length);
});

test("a state that comes late is shown in its workspace, under what was opened", async () => {
  const late = Promise.withResolvers<Reply<ViewState | null>>();
  const { saved } = restart({
    answers: {
      "view.read": ({ workspace }) =>
        workspace === services.id ? late.promise : { ok: true, value: null },
    },
  });
  await button("shared").click();
  await expect.element(row("a.py")).toBeVisible();
  await expect.element(nothingOpen).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("main"))
    .toHaveAttribute("aria-busy", "true");
  await row("lib.rs").click();
  await expect.element(shownTab).toHaveAccessibleName("lib.rs");
  window.dispatchEvent(new PageTransitionEvent("pagehide"));
  await switchTo("Services", "Tools");
  await expect.element(nothingOpen).toBeVisible();
  expect(saved).toEqual([]);
  late.resolve({ ok: true, value: threeTabs });
  await saveIsOver();
  expect(names()).toEqual([]);
  await switchTo("Tools", "Services");
  await expect.poll(names).toEqual(["c.py", "a.py", "lib.rs"]);
  await expect.element(shownTab).toHaveAccessibleName("lib.rs");
  await button("Back").click();
  await expect.element(shownTab).toHaveAccessibleName("a.py");
  await expect.poll(firstVisibleLine).toBe("line_100 = 100");
});

/** With the sidebar open, and the saved tabs still on their way. */
async function restartUnanswered() {
  const late = Promise.withResolvers<Reply<ViewState | null>>();
  const shown = restart({ answers: { "view.read": () => late.promise } });
  await button("shared").click();
  const answer = () => late.resolve({ ok: true, value: threeTabs });
  return { ...shown, answer };
}

/** The page goes on as far as it does before it draws. */
async function beforeItDraws(microtasks: number) {
  for (let ran = 0; ran < microtasks; ran += 1) await Promise.resolve();
}

test.each([3, 10, 50])(
  "a click %i microtasks after the state came closes none of its tabs",
  async (microtasks) => {
    const { saved, answer } = await restartUnanswered();
    await expect.element(row("lib.rs")).toBeVisible();
    const file = row("lib.rs").element() as HTMLElement;
    answer();
    await beforeItDraws(microtasks);
    file.click();
    await expect.poll(names).toEqual(["c.py", "a.py", "lib.rs"]);
    await expect.poll(() => saved.at(-1)?.state.tabs).toHaveLength(3);
    await button("Back").click();
    await expect.element(shownTab).toHaveAccessibleName("a.py");
    await button("Back").click();
    await expect.element(shownTab).toHaveAccessibleName("b.py");
  },
);

test.each([3, 10, 50])(
  "a click %i microtasks after a file was found gone doesn't bring it back",
  async (microtasks) => {
    const late = Promise.withResolvers<Reply<OpenFile[]>>();
    restart({
      states: { [services.id]: threeTabs },
      answers: { "files.gone": () => late.promise },
    });
    await expect.poll(names).toEqual(["c.py", "a.py", "b.py"]);
    const other = tab("b.py").element() as HTMLElement;
    late.resolve({
      ok: true,
      value: [{ repository: shared.id, path: "c.py" }],
    });
    await beforeItDraws(microtasks);
    other.click();
    await expect.element(shownTab).toHaveAccessibleName("b.py");
    await saveIsOver();
    expect(names()).toEqual(["a.py", "b.py"]);
  },
);

test("a file that was moved in before its state came stays where it is", async () => {
  const { saved, answer } = await restartUnanswered();
  await row("c.py").click();
  await clickInPlace("line_5 = 5");
  answer();
  await expect.poll(names).toEqual(["c.py", "a.py", "b.py"]);
  await expect.element(shownTab).toHaveAccessibleName("c.py");
  expect(firstVisibleLine()).toBe("line_1 = 1");
  await expect
    .poll(() => saved.at(-1)?.state.tabs[0])
    .toMatchObject({ path: "c.py", line: 4, scrollTop: 0 });
});

const goneOf = (...paths: string[]) => ({
  "files.gone": ({ files }: { files: OpenFile[] }) => ({
    ok: true as const,
    value: files.filter(({ path }) => paths.includes(path)),
  }),
});

test("files that are gone are left out, and it says which were open", async () => {
  const { saved } = restart({
    states: { [services.id]: threeTabs },
    answers: goneOf("a.py"),
  });
  await expect.poll(names).toEqual(["c.py", "b.py"]);
  await expect.element(shownTab).toHaveAccessibleName("b.py");
  await expect.poll(said).toContain("a.py");
  await expect
    .poll(() => saved.at(-1)?.state.history.places.map(({ path }) => path))
    .not.toContain("a.py");
  await button("Close").click();
  await expect.poll(said).toBe("");
});

test.each([
  ["the source", threeTabs, ".source"],
  ["the page, with no tab left", stateOf([tabAt("a.py", 1)]), "main"],
])(
  "closing what is said of files that are gone gives the focus to %s",
  async (_, state, holder) => {
    restart({ states: { [services.id]: state }, answers: goneOf("a.py") });
    await expect.poll(said).toContain("a.py");
    (button("Close").element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(said).toBe("");
    expect(document.activeElement?.closest(holder)).toBeTruthy();
  },
);

test("of many files that are gone it names a few", async () => {
  const paths = ["1.py", "2.py", "3.py", "4.py", "5.py"];
  restart({
    states: {
      [services.id]: {
        ...stateOf(paths.map((path) => tabAt(path, 1))),
        history: { places: [placeAt("6.py", 1)], at: 0 },
      },
    },
    answers: goneOf(...paths, "6.py"),
  });
  await expect.element(nothingOpen).toBeVisible();
  await expect.poll(said).toContain("1.py, 2.py, 3.py, 2 more");
});

test("a place that is gone leaves the ways back with nothing said", async () => {
  restart({
    states: { [services.id]: threeTabs },
    answers: {
      ...goneOf("b.py"),
      "view.read": () => ({
        ok: true,
        value: { ...threeTabs, tabs: threeTabs.tabs.slice(0, 2) },
      }),
    },
  });
  await expect.poll(names).toEqual(["c.py", "a.py"]);
  await expect.element(button("Back")).toBeDisabled();
  await expect.element(button("Forward")).toBeEnabled();
  expect(said()).toBe("");
});

test.each([
  ["is refused", async () => refusal("The disk is slow.")],
  [
    "is broken off",
    async () => {
      throw new Error("no answer");
    },
  ],
])("no file is left out when the question %s", async (_, answer) => {
  restart({
    states: { [services.id]: threeTabs },
    answers: { "files.gone": answer },
  });
  await expect.poll(firstVisibleLine).toBe("line_100 = 100");
  expect(names()).toEqual(["c.py", "a.py", "b.py"]);
  expect(said()).toBe("");
});

function refusal(
  message: string,
  category: HostError["category"] = "unavailable",
): Reply<never> {
  return { ok: false, error: { category, message } };
}

async function openAndLeave(name: string) {
  await row(name).click();
  await expect.element(shownTab).toHaveAccessibleName(name);
  await saveIsOver();
  window.dispatchEvent(new PageTransitionEvent("pagehide"));
}

test.each([
  ["refused", async () => refusal("The state is refused.")],
  [
    "broken off",
    async () => {
      throw new Error("The state is refused.");
    },
  ],
])(
  "a state that is %s is asked for again, and joins what was opened since",
  async (_, refused) => {
    let isRefused = true;
    let asked = 0;
    const { saved } = restart({
      answers: {
        "view.read": () => {
          asked += 1;
          return isRefused ? refused() : { ok: true, value: threeTabs };
        },
      },
    });
    await expect.element(nothingOpen).toBeVisible();
    await expect.poll(said).toContain("The state is refused.");
    await button("Close").click();
    await expect.poll(() => asked, { timeout: 5_000 }).toBeGreaterThan(2);
    expect(said()).toBe("");
    await button("shared").click();
    await openAndLeave("lib.rs");
    expect(saved).toEqual([]);
    isRefused = false;
    await expect
      .poll(names, { timeout: 5_000 })
      .toEqual(["c.py", "a.py", "lib.rs"]);
    await expect.poll(() => saved.at(-1)?.state.tabs).toHaveLength(3);
  },
);

test("a state that doesn't come is said, until it is there", async () => {
  const { saved, answer } = await restartUnanswered();
  await expect
    .poll(said, { timeout: 3_000 })
    .toContain("The app can't tell yet which files were open here.");
  await expect
    .element(page.getByRole("main"))
    .toHaveAttribute("aria-busy", "false");
  await expect.element(nothingOpen).toBeVisible();
  await openAndLeave("lib.rs");
  expect(saved).toEqual([]);
  answer();
  await expect.poll(names).toEqual(["c.py", "a.py", "lib.rs"]);
  await expect.poll(said).toBe("");
});

test("the state of a workspace that was removed isn't asked for again", async () => {
  let asked = 0;
  restart({
    answers: {
      "view.read": () => {
        asked += 1;
        return refusal("The workspace isn't there.", "not-found");
      },
    },
  });
  await expect.poll(said).toContain("The workspace isn't there.");
  await new Promise((resolve) => setTimeout(resolve, 3_000));
  expect(asked).toBe(1);
});

/** Opens a.py. Each save that `isRefused` picks by its number is refused. */
async function openWhileRefused(
  isRefused: (sent: number) => boolean,
  category?: HostError["category"],
) {
  const sent: Params<"view.save">[] = [];
  restart({
    answers: {
      "view.save": (asked) => {
        sent.push(asked);
        return isRefused(sent.length)
          ? refusal("", category)
          : { ok: true, value: undefined };
      },
    },
  });
  await button("shared").click();
  await row("a.py").dblClick();
  await expect.element(shownTab).toHaveAccessibleName("a.py");
  return sent;
}

const seconds = (count: number) =>
  new Promise((resolve) => setTimeout(resolve, count * 1_000));

test("a save that is refused is sent again until it is taken, with pauses", async () => {
  const sent = await openWhileRefused((count) => count <= 2);
  await expect.poll(() => sent.length).toBe(1);
  await seconds(1);
  expect(sent).toHaveLength(1);
  await expect.poll(() => sent.length, { timeout: 6_000 }).toBe(3);
  await seconds(3);
  expect(sent).toEqual([sent[0], sent[0], sent[0]]);
});

test("a change goes before the save that was refused", async () => {
  const sent = await openWhileRefused((count) => count === 1);
  await expect.poll(() => sent.length).toBe(1);
  await button("Close a.py").click();
  await expect.poll(() => sent.at(-1)?.state.tabs).toEqual([]);
  await seconds(3);
  expect(sent).toHaveLength(2);
});

test("the same state is sent again when the page goes after a refusal", async () => {
  const sent = await openWhileRefused((count) => count === 1);
  await expect.poll(() => sent.length).toBe(1);
  await seconds(0.1);
  window.dispatchEvent(new PageTransitionEvent("pagehide"));
  expect(sent).toEqual([sent[0], sent[0]]);
});

test("a refused save of a workspace that was left is sent again too", async () => {
  const sent = await openWhileRefused((count) => count === 1);
  await switchTo("Services", "Tools");
  await expect.poll(() => sent.length, { timeout: 5_000 }).toBe(2);
  expect(sent[1]).toEqual(sent[0]);
  expect(sent[0]).toMatchObject({ workspace: services.id });
});

test("nothing is saved again for a workspace that was removed", async () => {
  const sent = await openWhileRefused(() => true, "not-found");
  await expect.poll(() => sent.length).toBe(1);
  await seconds(3);
  expect(sent).toHaveLength(1);
});

test("changes that go on without a pause are saved within a second", async () => {
  const { saved } = restart({ states: { [services.id]: threeTabs } });
  await expect.poll(firstVisibleLine).toBe("line_100 = 100");
  await saveIsOver();
  const before = saved.length;
  for (let moved = 1; moved <= 14; moved += 1) {
    scroller().scrollTop = topOf(100 + moved);
    await seconds(0.1);
  }
  expect(saved.length).toBeGreaterThan(before);
});

test("in a file that is shorter now, the cursor is at the nearest place", async () => {
  restart({
    states: { [services.id]: threeTabs },
    files: { ...disk, "a.py": fileOf(lines(1, 40)), "b.py": "" },
  });
  await expect.element(lineOf(40)).toBeInViewport();
  await vi.waitFor(() =>
    expect(selection()).toEqual({ text: "", endsAtStart: false }),
  );
  await button("Back").click();
  await expect.element(shownTab).toHaveAccessibleName("b.py");
  await vi.waitFor(() => expect(selection().text).toBe(""));
  await button("Forward").click();
  await expect.element(lineOf(40)).toBeInViewport();
});

test.each([
  ["starts", { line: 60, anchor: { line: 4, column: 0 } }],
  ["ends", { line: 4, anchor: { line: 60, column: 0 } }],
])(
  "a selection that %s in the part of a file that is left is dropped",
  async (_, selected) => {
    const state = stateOf([{ ...tabAt("a.py", 1), ...selected }]);
    restart({
      states: { [services.id]: state },
      files: { ...disk, "a.py": fileOf(lines(1, 40)) },
    });
    await expect.element(shownTab).toHaveAccessibleName("a.py");
    await expect.poll(firstVisibleLine).toBe("line_1 = 1");
    expect(selection().text).toBe("");
  },
);

test("a file that can't be shown now keeps its tab and its place", async () => {
  const { saved } = restart({
    states: { [services.id]: threeTabs },
    files: { ...disk, "a.py": { kind: "not-text" } },
  });
  await expect.element(shownTab).toHaveAccessibleName("a.py");
  await tab("c.py").click();
  await expect.poll(firstVisibleLine).toBe("line_50 = 50");
  await expect
    .poll(() => saved.at(-1)?.state.tabs[1])
    .toEqual({ ...threeTabs.tabs[1], view: "source" });
});

test("the tabs of a missing repository stay until it is located", async () => {
  const lost = { ...missingSvcLive };
  let repository: Repository = lost;
  const answers: Partial<LiveAnswers> = {
    "workspace.list": () =>
      workspaceList([{ ...services, repositories: [shared, repository] }]),
    "files.read": ({ path }) =>
      repository.state === "missing"
        ? refusal("The folder of svc-live can't be found.")
        : textOf(disk, path),
  };
  const { host } = restart({
    states: {
      [services.id]: stateOf([{ ...tabAt("a.py", 70), repository: lost.id }]),
    },
    answers,
  });
  await expect.element(panel).toMatchTextContent("can't be found");
  repository = { ...lost, state: "present" };
  host.tell("workspace.changed", { dropped: [], located: [lost.id] });
  await expect.poll(firstVisibleLine).toBe("line_70 = 70");
});

test("a repository that is removed takes its tabs with it", async () => {
  const other = { ...core };
  let repositories = [shared, other];
  const { host, saved } = restart({
    states: {
      [services.id]: stateOf([
        tabAt("a.py", 5),
        { ...tabAt("b.py", 6), repository: other.id },
      ]),
    },
    answers: {
      "workspace.list": () => workspaceList([{ ...services, repositories }]),
    },
  });
  await expect.poll(names).toEqual(["a.py", "b.py"]);
  repositories = [shared];
  host.tell("workspace.changed", { dropped: [other.id], located: [] });
  await expect.poll(names).toEqual(["a.py"]);
  await expect.poll(() => saved.at(-1)?.state.tabs).toHaveLength(1);
});

test("the keys go back after a restore without a click", async () => {
  restart({ states: { [services.id]: threeTabs } });
  await expect.poll(firstVisibleLine).toBe("line_100 = 100");
  (document.activeElement as HTMLElement).blur();
  await userEvent.keyboard(BACK);
  await expect.element(shownTab).toHaveAccessibleName("b.py");
});

type SavedSidebar = ViewState["sidebar"];

const closedTree = { open: false, folders: [] };
const sidebarOf = (more: Partial<SavedSidebar>, tabs: SavedTab[] = []) => ({
  ...stateOf(tabs),
  sidebar: { ...closedSidebar, ...more },
});
const filesOpen = (
  { id }: Repository,
  ...folders: string[]
): SavedSidebar["repositories"] => ({
  [id]: { files: openTree(...folders), libraries: closedTree },
});
const navigation = page.getByRole("navigation");
const sidebarButton = button("Sidebar");
const trees = () => document.querySelector(".sidebar-trees") as HTMLElement;
const nested: Disk = {
  "docs/guide.md": long,
  "src/app/main.py": long,
  "src/lib.py": long,
  "top.py": long,
};
const rowNames = () =>
  page
    .getByRole("treeitem")
    .elements()
    .map(({ textContent }) => textContent);
const foldersOf = (state: ViewState | undefined, { id } = shared) =>
  state?.sidebar.repositories[id]?.files;

test("a hidden sidebar is hidden again, in its own workspace", async () => {
  const { saved } = restart({
    states: { [services.id]: sidebarOf({ shown: false }) },
  });
  await expect.element(nothingOpen).toBeVisible();
  await expect.element(navigation).not.toBeInTheDocument();
  await expect.element(sidebarButton).toHaveAttribute("aria-expanded", "false");
  await sidebarButton.click();
  await expect.element(navigation).toBeVisible();
  await expect
    .poll(() => saved.at(-1)?.state.sidebar)
    .toEqual({ ...closedSidebar, shown: true });
  await sidebarButton.click();
  await expect.element(navigation).not.toBeInTheDocument();
  await expect.poll(() => saved.at(-1)?.state.sidebar.shown).toBe(false);
});

test("a sidebar that is hidden with the focus in it gives it to its button", async () => {
  restart({ states: { [tools.id]: sidebarOf({ shown: false }) } });
  await switchTo("Services", "Tools");
  await expect.element(navigation).not.toBeInTheDocument();
  await expect.element(sidebarButton).toHaveFocus();
});

test("restores the open repositories, folders and libraries", async () => {
  const repositories = {
    [shared.id]: {
      files: openTree("src", "src/app"),
      libraries: openTree("alib 1.2.0"),
    },
  };
  const { host, saved } = restart({
    files: nested,
    states: {
      [services.id]: sidebarOf({ repositories }),
      [tools.id]: sidebarOf({ repositories: filesOpen(core, "docs") }),
    },
  });
  await expect
    .poll(rowNames)
    .toEqual([
      "docs",
      "src",
      "app",
      "main.py",
      "lib.py",
      "top.py",
      "alib 1.2.0",
      "alib-1.2.0.dist-info",
      "alib",
    ]);
  expect(host.asked.map(([name]) => name).sort()).toEqual([
    "files.list",
    "libraries.list",
  ]);
  await saveIsOver();
  expect(saved).toEqual([]);

  await switchTo("Services", "Tools");
  await expect.poll(rowNames).toEqual(["docs", "guide.md", "src", "top.py"]);
  await row("docs").click();
  await expect
    .poll(() => foldersOf(saved.at(-1)?.state, core))
    .toEqual(openTree());
});

test("the lists are asked for once the open tab is read, or can't be", async () => {
  const read = Promise.withResolvers<Reply<never>>();
  const { host } = restart({
    states: {
      [services.id]: sidebarOf({ repositories: filesOpen(shared) }, [
        tabAt("a.py", 1),
      ]),
    },
    answers: { "files.read": () => read.promise },
  });
  await expect
    .poll(() => host.asked.map(([name]) => name))
    .toEqual(["files.read"]);
  await seconds(0.5);
  expect(host.asked).toHaveLength(1);
  read.resolve(refusal("The folder is silent."));
  await expect
    .poll(() => host.asked.map(([name]) => name))
    .toEqual(["files.read", "files.list"]);
  await expect.element(row("a.py")).toBeVisible();
  expect(host.asked).toHaveLength(2);
});

test("an open folder that is gone, or a file by now, isn't kept", async () => {
  const { saved } = restart({
    files: nested,
    states: {
      [services.id]: sidebarOf({
        repositories: {
          [shared.id]: {
            files: openTree("gone", "src", "top.py", "src/ap"),
            libraries: openTree("alib 1.1.0", "alib 1.2.0"),
          },
        },
      }),
    },
  });
  await expect
    .poll(() => saved.at(-1)?.state.sidebar.repositories)
    .toEqual({
      [shared.id]: {
        files: openTree("src"),
        libraries: openTree("alib 1.2.0"),
      },
    });
});

test("folders stay open while their repository can't be listed", async () => {
  let reply: Reply<string[]> = refusal("Git is silent.");
  const problem = {
    message: "A lock is held.",
    command: null,
    asksTrust: false,
    cargoMessage: null,
  };
  const { host, saved } = restart({
    states: {
      [services.id]: sidebarOf({
        repositories: {
          [shared.id]: {
            files: openTree("src"),
            libraries: openTree("alib 1.2.0"),
          },
        },
      }),
    },
    answers: {
      "files.list": () => reply,
      "libraries.list": () => ({
        ok: true,
        value: { found: [], problems: [problem] },
      }),
    },
  });
  await expect.element(page.getByText("Git is silent.")).toBeVisible();
  reply = { ok: true, value: [] };
  await button("List shared again").click();
  await expect.element(page.getByText("No files")).toBeVisible();
  await saveIsOver();
  expect(saved).toEqual([]);
  reply = { ok: true, value: Object.keys(nested) };
  host.tell("files.changed", { repository: shared.id, paths: ["src"] });
  await expect
    .poll(rowNames)
    .toEqual(["docs", "src", "app", "lib.py", "top.py"]);
});

test("the folders of a missing repository come back with it", async () => {
  const lost = { ...missingSvcLive };
  let repository: Repository = lost;
  const { host, saved } = restart({
    files: nested,
    states: {
      [services.id]: sidebarOf({
        repositories: filesOpen(lost, "gone", "src"),
      }),
    },
    answers: {
      "workspace.list": () =>
        workspaceList([{ ...services, repositories: [shared, repository] }]),
    },
  });
  await expect.element(button("shared")).toBeVisible();
  await button("shared").click();
  await expect.poll(() => foldersOf(saved.at(-1)?.state)).toEqual(openTree());
  expect(foldersOf(saved.at(-1)?.state, lost)).toEqual(openTree("gone", "src"));
  expect(host.asked).toEqual([["files.list", { repository: shared.id }]]);
  await button("shared").click();
  repository = { ...lost, state: "present" };
  host.tell("workspace.changed", { dropped: [], located: [lost.id] });
  await expect
    .poll(rowNames)
    .toEqual(["docs", "src", "app", "lib.py", "top.py"]);
  await expect
    .poll(() => foldersOf(saved.at(-1)?.state, lost))
    .toEqual(openTree("src"));
});

test("a repository that is back by itself is listed too", async () => {
  let repository: Repository = { ...missingSvcLive };
  const { host } = restart({
    states: {
      [services.id]: sidebarOf({ repositories: filesOpen(repository) }),
    },
    answers: {
      "workspace.list": () =>
        workspaceList([{ ...services, repositories: [repository] }]),
    },
  });
  await expect.element(nothingOpen).toBeVisible();
  expect(host.asked).toEqual([]);
  repository = { ...repository, state: "present" };
  host.tell("workspace.changed", { dropped: [], located: [] });
  await expect.element(row("a.py")).toBeVisible();
});

const tall: Disk = Object.fromEntries(
  Array.from({ length: 200 }, (_, at) => [`${1_000 + at}.py`, long]),
);
/** Two repositories, each with more files than the sidebar has room for. */
const twoTall = (scrollTop: number): Pick<Restart, "files" | "states"> => ({
  files: tall,
  states: {
    [services.id]: sidebarOf({
      scrollTop,
      repositories: { ...filesOpen(shared), ...filesOpen(core) },
    }),
  },
});
const oneWorkspace = switchable([
  { ...services, repositories: [shared, core] },
  { ...tools, repositories: [] },
]);
const tallList: Reply<string[]> = { ok: true, value: Object.keys(tall) };
const silent = () => new Promise<never>(() => {});
/** With the first repository listed, and the other one not until `release`. */
async function restartHalfListed() {
  const held = Promise.withResolvers<Reply<string[]>>();
  const { saved } = restart({
    ...twoTall(7_000),
    answers: {
      ...oneWorkspace,
      "files.list": ({ repository }: { repository: string }) =>
        repository === core.id ? held.promise : tallList,
    },
  });
  await expect.element(row("1001.py").first()).toBeVisible();
  return { saved, release: () => held.resolve(tallList) };
}

test("the sidebar is scrolled to where it was once its lists are there", async () => {
  const { saved, release } = await restartHalfListed();
  await seconds(0.3);
  expect(trees().scrollTop).toBe(0);
  release();
  await expect.poll(() => trees().scrollTop).toBe(7_000);
  await saveIsOver();
  expect(saved).toEqual([]);
});

test("links that come above it don't move the place in the sidebar", async () => {
  const links = Promise.withResolvers<Reply<never>>();
  restart({
    ...twoTall(7_000),
    answers: { ...oneWorkspace, "links.list": () => links.promise },
  });
  await expect.poll(() => trees().scrollTop).toBe(7_000);
  await seconds(0.3);
  const found = [{ from: shared.id, to: core.id }];
  links.resolve({ ok: true, value: { found, problems: [] } as never });
  await expect.element(button("core, linked repository")).toBeInTheDocument();
  await seconds(0.3);
  expect(trees().scrollTop).toBe(7_000);
});

test.each<[string, () => Promise<void> | void, number]>([
  [
    "turns the wheel",
    () => {
      trees().dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
      trees().scrollTop = 120;
    },
    120,
  ],
  ["clicks", () => row("1001.py").first().click(), 0],
  [
    "presses a key",
    async () => {
      button("shared").element().focus();
      await userEvent.keyboard("{Shift}");
    },
    0,
  ],
  [
    "goes to a button",
    () => (button("shared").element() as HTMLElement).focus(),
    0,
  ],
])(
  "the sidebar stays where it is once the user %s in it",
  async (_, act, top) => {
    const { saved, release } = await restartHalfListed();
    await act();
    release();
    await expect.poll(() => page.getByRole("tree").elements()).toHaveLength(2);
    await seconds(0.3);
    expect(trees().scrollTop).toBe(top);
    trees().scrollTop = 200;
    await expect.poll(() => saved.at(-1)?.state.sidebar.scrollTop).toBe(200);
  },
);

test("a silent repository holds the place in the sidebar for five seconds", async () => {
  const { saved, release } = await restartHalfListed();
  await seconds(3.5);
  expect(trees().scrollTop).toBe(0);
  await expect
    .poll(() => trees().scrollTop, { timeout: 3_000 })
    .toBeGreaterThan(4_000);
  const nearest = trees().scrollTop;
  release();
  await seconds(0.5);
  expect(trees().scrollTop).toBe(nearest);
  await saveIsOver();
  expect(saved).toEqual([]);
});

test("the lists wait a second for a silent tab, and the place five for them", async () => {
  const at: { read?: number; listed?: number; scrolled?: number } = {};
  const repositories = { ...filesOpen(shared), ...filesOpen(core) };
  const state = sidebarOf({ scrollTop: 7_000, repositories }, [
    tabAt("1001.py", 1),
  ]);
  restart({
    files: tall,
    states: { [services.id]: state },
    answers: {
      ...oneWorkspace,
      "files.read": () => {
        at.read = performance.now();
        return silent();
      },
      "files.list": ({ repository }) => {
        at.listed ??= performance.now();
        return repository === core.id ? silent() : tallList;
      },
    },
  });
  await expect
    .element(row("1002.py").first(), { timeout: 4_000 })
    .toBeVisible();
  trees().addEventListener("scroll", () => {
    at.scrolled ??= performance.now();
  });
  await expect.poll(() => at.scrolled, { timeout: 8_000 }).toBeGreaterThan(0);
  const { read = 0, listed = 0, scrolled = 0 } = at;
  expect(listed - read).toBeGreaterThan(900);
  expect(listed - read).toBeLessThan(2_000);
  expect(scrolled - listed).toBeGreaterThan(4_900);
  expect(scrolled - listed).toBeLessThan(6_500);
});

test("the place waits for the lists of libraries too", async () => {
  const libraries = Promise.withResolvers<Reply<never>>();
  const { saved } = restart({
    files: tall,
    states: {
      [services.id]: sidebarOf({
        scrollTop: 300,
        repositories: {
          [shared.id]: { files: openTree(), libraries: openTree() },
        },
      }),
    },
    answers: { "libraries.list": () => libraries.promise },
  });
  await expect.element(row("1001.py")).toBeVisible();
  await seconds(0.3);
  expect(trees().scrollTop).toBe(0);
  libraries.resolve({ ok: true, value: { found: [], problems: [] } as never });
  await expect.poll(() => trees().scrollTop).toBe(300);
  await saveIsOver();
  expect(saved).toEqual([]);
});

const noLibraries: Pick<Restart, "states" | "answers"> = {
  states: {
    [services.id]: sidebarOf({
      scrollTop: 7_000,
      repositories: {
        [shared.id]: { files: openTree(), libraries: openTree() },
      },
    }),
  },
  answers: {
    "libraries.list": () => ({
      ok: true,
      value: {
        found: [],
        problems: [
          {
            message: "uv is silent.",
            command: null,
            asksTrust: false,
            cargoMessage: null,
          },
        ],
      },
    }),
  },
};

test.each<[string, Pick<Restart, "states" | "answers">]>([
  [
    "a list is refused",
    {
      answers: {
        ...oneWorkspace,
        "files.list": ({ repository }) =>
          repository === core.id ? refusal("Git is silent.") : tallList,
      },
    },
  ],
  [
    "a repository is missing",
    {
      answers: switchable([
        {
          ...services,
          repositories: [shared, { ...core, state: "missing" }],
        },
        { ...tools, repositories: [] },
      ]),
    },
  ],
  ["the libraries have a problem", noLibraries],
])(
  "a place that isn't there since %s is kept until the sidebar is used",
  async (_, more) => {
    const { saved } = restart({ ...twoTall(7_000), ...more });
    await expect.poll(() => trees().scrollTop).toBeGreaterThan(1_000);
    expect(trees().scrollTop).toBeLessThan(6_000);
    await saveIsOver();
    expect(saved).toEqual([]);
    trees().dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
    trees().scrollTop = 200;
    await expect.poll(() => saved.at(-1)?.state.sidebar.scrollTop).toBe(200);
  },
);

test("a place that was given up isn't taken up later", async () => {
  let ofCore: Reply<string[]> = refusal("Git is silent.");
  const { host, saved } = restart({
    ...twoTall(7_000),
    answers: {
      ...oneWorkspace,
      "files.list": ({ repository }) =>
        repository === core.id ? ofCore : tallList,
    },
  });
  await expect.poll(() => trees().scrollTop).toBeGreaterThan(1_000);
  const nearest = trees().scrollTop;
  ofCore = tallList;
  host.tell("files.changed", { repository: core.id, paths: ["1001.py"] });
  await expect.poll(() => page.getByRole("tree").elements()).toHaveLength(2);
  await seconds(5.5);
  expect(trees().scrollTop).toBe(nearest);
  expect(saved).toEqual([]);
});

test("a scroll is saved by itself, also long after the start", async () => {
  const { saved } = restart({
    files: tall,
    states: {
      [services.id]: sidebarOf({
        scrollTop: 300.4,
        repositories: filesOpen(shared),
      }),
    },
  });
  await expect.poll(() => trees().scrollTop).toBeGreaterThanOrEqual(300);
  await seconds(5.5);
  trees().scrollTop = 500;
  await expect.poll(() => saved.at(-1)?.state.sidebar.scrollTop).toBe(500);
  await sidebarButton.click();
  await expect.element(navigation).not.toBeInTheDocument();
  await sidebarButton.click();
  await expect.element(navigation).toBeVisible();
  await expect.poll(() => trees().scrollTop).toBe(500);
  trees().scrollTop = 600;
  await expect.poll(() => saved.at(-1)?.state.sidebar.scrollTop).toBe(600);
});

test("each workspace has its own place in the sidebar", async () => {
  const { saved } = restart({
    files: tall,
    states: {
      [services.id]: sidebarOf({
        scrollTop: 900,
        repositories: filesOpen(shared),
      }),
      [tools.id]: sidebarOf({ scrollTop: 400, repositories: filesOpen(core) }),
    },
  });
  await expect.poll(() => trees().scrollTop).toBe(900);
  await switchTo("Services", "Tools");
  await expect.poll(() => trees().scrollTop).toBe(400);
  await seconds(0.3);
  trees().scrollTop = 500;
  await seconds(0.3);
  await switchTo("Tools", "Services");
  await expect.poll(() => trees().scrollTop).toBe(900);
  await switchTo("Services", "Tools");
  await expect.poll(() => trees().scrollTop).toBe(500);
  const tops = saved.map(({ workspace, state }) => [
    workspace,
    state.sidebar.scrollTop,
  ]);
  expect(tops).toEqual([[tools.id, 500]]);
});

test("a hidden sidebar is where it was once it is shown", async () => {
  const state = twoTall(7_000).states?.[services.id] as ViewState;
  const hidden = { ...state, sidebar: { ...state.sidebar, shown: false } };
  const { host } = restart({
    files: tall,
    states: { [services.id]: hidden },
    answers: oneWorkspace,
  });
  await expect.poll(() => host.asked).toHaveLength(2);
  await seconds(0.3);
  await sidebarButton.click();
  await expect.poll(() => trees().scrollTop).toBe(7_000);
});

async function restartLate(state: ViewState, meanwhile: () => Promise<void>) {
  const late = Promise.withResolvers<Reply<ViewState | null>>();
  const app = restart({
    files: { ...tall, "a.py": long },
    answers: { ...oneWorkspace, "view.read": () => late.promise },
  });
  await expect.element(button("core")).toBeVisible();
  await meanwhile();
  await expect
    .poll(said, { timeout: 4_000 })
    .toContain("which files were open here");
  late.resolve({ ok: true, value: state });
  return app;
}

test("a sidebar that is used stays where it is when its state comes late", async () => {
  const state = sidebarOf({
    shown: false,
    scrollTop: 300,
    repositories: { ...filesOpen(shared), ...filesOpen(core) },
  });
  await restartLate(state, () => button("shared").click());
  await expect.poll(() => page.getByRole("tree").elements()).toHaveLength(2);
  await seconds(0.3);
  await expect.element(navigation).toBeVisible();
  expect(trees().scrollTop).toBe(0);
});

test("a sidebar that nobody used is as it was when its state comes late", async () => {
  const state = sidebarOf({
    scrollTop: 300,
    repositories: filesOpen(shared),
  });
  await restartLate(state, async () => {});
  await expect.poll(() => trees().scrollTop).toBe(300);
});

test("a sidebar that was hidden and shown again stays shown when its state comes late", async () => {
  await restartLate(sidebarOf({ shown: false }), async () => {
    await sidebarButton.click();
    await sidebarButton.click();
  });
  await expect.poll(said).toBe("");
  await expect.element(navigation).toBeVisible();
});

const focusLeft = (tabs = [tabAt("a.py", 100)]): ViewState => ({
  ...stateOf(tabs),
  sourceHasFocus: true,
});

test("the source has the focus again, and its keys work at once", async () => {
  const { saved } = restart({ states: { [services.id]: focusLeft() } });
  await expect.element(page.getByRole("textbox")).toHaveFocus();
  await expect.poll(firstVisibleLine).toBe("line_100 = 100");
  await userEvent.keyboard("{ArrowDown}");
  await expect.poll(() => saved.at(-1)?.state.tabs[0]?.line).toBe(100);
  expect(saved.at(-1)?.state.sourceHasFocus).toBe(true);
});

test("without the focus in the source, a start gives it to nothing", async () => {
  restart({ states: { [services.id]: stateOf([tabAt("a.py", 100)]) } });
  await expect.poll(firstVisibleLine).toBe("line_100 = 100");
  await seconds(0.3);
  expect(document.activeElement).toBe(document.body);
});

test("whether the source has the focus is saved", async () => {
  const { saved } = restart({
    states: { [services.id]: stateOf([tabAt("a.py", 1)]) },
  });
  await lineOf(3).click({ scroll: "none", position: { x: 2, y: 10 } });
  await expect.poll(() => saved.at(-1)?.state.sourceHasFocus).toBe(true);
  await sidebarButton.click();
  await expect.poll(() => saved.at(-1)?.state.sourceHasFocus).toBe(false);
});

test("the source takes no focus from what the user went to since", async () => {
  const read = Promise.withResolvers<Reply<never>>();
  restart({
    states: { [services.id]: focusLeft() },
    answers: { "files.read": () => read.promise },
  });
  await expect.element(tab("a.py")).toBeVisible();
  await button("shared").click();
  await expect.element(button("shared")).toHaveFocus();
  (button("shared").element() as HTMLElement).blur();
  read.resolve(textOf(disk, "a.py"));
  await expect.poll(firstVisibleLine).toBe("line_100 = 100");
  await seconds(0.3);
  expect(document.activeElement).toBe(document.body);
});

test("a state that comes late gives the source no focus", async () => {
  await restartLate(focusLeft(), async () => {});
  await expect.poll(firstVisibleLine).toBe("line_100 = 100");
  await seconds(0.3);
  expect(document.activeElement).toBe(document.body);
});

test("the source that lost the focus to nothing isn't saved with it", async () => {
  const { saved } = restart({ states: { [services.id]: focusLeft() } });
  const text = page.getByRole("textbox");
  await expect.element(text).toHaveFocus();
  // What the browser sends when the window itself loses the focus.
  text.element().dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  await saveIsOver();
  expect(saved.filter(({ state }) => !state.sourceHasFocus)).toEqual([]);
  (text.element() as HTMLElement).blur();
  await expect.poll(() => saved.at(-1)?.state.sourceHasFocus).toBe(false);
});

test("a source isn't saved with a focus that something else has at the start", async () => {
  const state = Promise.withResolvers<Reply<ViewState | null>>();
  const { saved } = restart({ answers: { "view.read": () => state.promise } });
  await expect.element(button("shared")).toBeVisible();
  (button("shared").element() as HTMLElement).focus();
  state.resolve({ ok: true, value: focusLeft() });
  await expect.poll(() => saved.at(-1)?.state.sourceHasFocus).toBe(false);
  await expect.element(button("shared")).toHaveFocus();
});

test("the source takes no focus on a switch to another workspace", async () => {
  const inTools = focusLeft([{ ...tabAt("a.py", 100), repository: core.id }]);
  restart({ states: { [tools.id]: inTools } });
  await switchTo("Services", "Tools");
  await expect.poll(firstVisibleLine).toBe("line_100 = 100");
  await expect.element(button("Workspace: Tools")).toHaveFocus();
});

test.each([
  ["with nothing open", stateOf([])],
  ["whose text isn't there yet", focusLeft()],
])(
  "the source takes no focus on a switch from a workspace %s",
  async (_, first) => {
    const inTools = focusLeft([{ ...tabAt("a.py", 100), repository: core.id }]);
    const { host } = restart({
      states: { [services.id]: first, [tools.id]: inTools },
      answers: {
        "files.read": ({ repository, path }) =>
          repository === core.id ? textOf(disk, path) : silent(),
      },
    });
    await expect
      .element(page.getByRole("main"))
      .toHaveAttribute("aria-busy", "false");
    const id = `workspace.switch:${tools.id}`;
    host.tell("command.run", { page: "main", id });
    await expect.poll(firstVisibleLine).toBe("line_100 = 100");
    await seconds(0.3);
    expect(document.activeElement).toBe(document.body);
  },
);

test("what is said closes by itself and gives the focus to the page", async () => {
  await restartLate(stateOf([tabAt("a.py", 100)]), async () => {
    await expect.element(button("Close"), { timeout: 4_000 }).toBeVisible();
    (button("Close").element() as HTMLElement).focus();
  });
  await expect.poll(said).toBe("");
  await expect.element(page.getByRole("main")).toHaveFocus();
});
