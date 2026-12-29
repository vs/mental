import * as fc from "fast-check";
import { expect, test } from "vitest";
import {
  MOST_SAVED_FOLDERS,
  MOST_SAVED_PLACES,
  MOST_SAVED_TABS,
  type SavedPlace,
  viewState,
} from "../host/contract.ts";
import { noHistory, type Spot, visit } from "../ui/state/history.ts";
import {
  noTabs,
  openLasting,
  openTemporary,
  type TabsState,
  tabId,
} from "../ui/state/tabs.ts";
import {
  joinedFolders,
  joinedHistory,
  joinedTabs,
  nothingOpen,
  openIn,
  type Restored,
  restored,
  type View,
  viewStateOf,
} from "../ui/state/view-state.ts";
import { closedSidebar, openTree, savedStates } from "./support/view-state.ts";

const repository = "6f0f2f0e-55a5-4c0e-9a55-0f7e35a1c001";
const spot = (path: string, line = 0): Spot => ({
  place: { repository, path, line, column: 0 },
  scrollTop: line,
});
const opened = (...paths: string[]) =>
  paths.reduce((tabs, path) => openLasting(tabs, { repository, path }), noTabs);
const viewOf = (tabs: TabsState, more: Partial<View> = {}): View => ({
  tabs,
  history: noHistory,
  spotOf: ({ path }) => spot(path),
  sidebar: { shown: true, scrollTop: () => 0, repositories: [] },
  sourceHasFocus: false,
  ...more,
});
const pathsOf = (tabs: { path: string }[]) => tabs.map(({ path }) => path);
/** The view of a page that has only what was restored. */
const again = ({ spots, sidebar, ...restored }: Restored): View => ({
  ...restored,
  sidebar: {
    shown: sidebar.shown,
    scrollTop: () => sidebar.scrollTop,
    repositories: Object.entries(sidebar.repositories).map(
      ([id, { files, libraries }]) => ({
        id,
        files: openIn(files),
        libraries: openIn(libraries),
      }),
    ),
  },
  spotOf: (file) =>
    spots.find(({ place }) => tabId(place) === tabId(file)) as Spot,
});

test("any saved state is the same after it is restored and saved", async () => {
  await fc.assert(
    fc.property(savedStates, (state) => {
      expect(viewStateOf(again(restored(state)))).toEqual(state);
    }),
  );
});

test("with nothing open there is nothing to restore", () => {
  const nothing = restored(nothingOpen);
  expect(nothing).toEqual({
    tabs: noTabs,
    history: noHistory,
    spots: [],
    sidebar: closedSidebar,
    sourceHasFocus: false,
  });
  expect(viewStateOf(again(nothing))).toEqual(nothingOpen);
});

test("a restored tab waits until it is shown", () => {
  const { tabs } = restored(viewStateOf(viewOf(opened("a.py", "b.py"))));
  expect(tabs.tabs.map(({ waits }) => waits)).toEqual([true, true]);
  expect(tabs.selected).toBe(tabId({ repository, path: "b.py" }));
});

test.each([
  ["a.md", { line: 0, column: 0, scrollTop: 0 }, "page"],
  ["a.md", { line: 1, column: 0, scrollTop: 0 }, "source"],
  ["a.md", { line: 0, column: 1, scrollTop: 0 }, "source"],
  ["a.md", { line: 0, column: 0, scrollTop: 1 }, "source"],
  ["a.md", { line: 0, column: 0 }, "source"],
  ["a.py", { line: 0, column: 0, scrollTop: 0 }, "source"],
])(
  "%s left at %o before a tab had a view is shown as its %s",
  (path, left, view) => expect(viewOnceRestored(path, left)).toBe(view),
);

test.each([
  ["a.md", "page"],
  ["a.py", "source"],
])("%s that is saved as a page is shown as its %s", (path, view) => {
  const left = { line: 0, column: 0, view: "page" } as const;
  expect(viewOnceRestored(path, left)).toBe(view);
});

function viewOnceRestored(
  path: string,
  left: Omit<SavedPlace, "repository" | "path">,
) {
  const tabs = [{ repository, path, ...left, lasting: true }];
  return restored({ ...nothingOpen, tabs, active: 0 }).spots[0]?.view;
}

test("no text of a file is saved, and no scroll above its top", () => {
  const left: Spot = {
    ...spot("a.py", 3),
    anchor: { line: 2, column: 1 },
    scrollTop: -12.5,
    content: { text: "secret" },
    installedCopy: null,
  };
  const saved = viewStateOf(
    viewOf(opened("a.py"), {
      spotOf: () => left,
      history: { spots: [left], at: 0 },
      sidebar: { shown: false, scrollTop: () => -3, repositories: [] },
    }),
  );
  const place = {
    ...left.place,
    anchor: { line: 2, column: 1 },
    scrollTop: 0,
    view: "source",
  };
  expect(saved).toEqual({
    format: 1,
    tabs: [{ ...place, lasting: true }],
    active: 0,
    history: { places: [place], at: 0 },
    sidebar: { shown: false, scrollTop: 0, repositories: {} },
    sourceHasFocus: false,
  });
  expect(viewState.parse(saved)).toEqual(saved);
});

const names = (length: number) =>
  Array.from({ length }, (_, index) => `${index}.py`);

test.each([
  [MOST_SAVED_TABS - 1, 0, 0],
  [MOST_SAVED_TABS, 0, 0],
  [MOST_SAVED_TABS + 1, 1, 0],
  [MOST_SAVED_TABS + 50, 50, 0],
  [MOST_SAVED_TABS + 50, 49, 0],
  [MOST_SAVED_TABS + 50, MOST_SAVED_TABS + 49, MOST_SAVED_TABS - 1],
])(
  "of %i tabs with number %i open, the oldest are left out",
  (length, open, active) => {
    const all = names(length);
    const selected = tabId({ repository, path: `${open}.py` });
    const saved = viewStateOf(viewOf({ ...opened(...all), selected }));
    expect(viewState.parse(saved)).toEqual(saved);
    expect(saved.active).toBe(active);
    expect(saved.tabs[active]?.path).toBe(`${open}.py`);
    const kept = all.slice(-MOST_SAVED_TABS);
    if (!kept.includes(`${open}.py`)) kept.splice(0, 1, `${open}.py`);
    expect(pathsOf(saved.tabs)).toEqual(kept);
  },
);

test("a history as long as it gets is saved whole", () => {
  const history = names(MOST_SAVED_PLACES + 1).reduce(
    (before, path) => visit(before, undefined, spot(path)),
    noHistory,
  );
  const saved = viewStateOf(viewOf(noTabs, { history }));
  expect(saved.history.places).toHaveLength(MOST_SAVED_PLACES);
  expect(viewState.parse(saved)).toEqual(saved);
});

const folderNames = (length: number) =>
  Array.from({ length }, (_, index) => `folder${index}`);

test.each([
  [MOST_SAVED_FOLDERS - 1, 0],
  [MOST_SAVED_FOLDERS, 0],
  [MOST_SAVED_FOLDERS + 1, 1],
])(
  "of %i open folders of a tree, the oldest %i are left out",
  (length, dropped) => {
    const folders = folderNames(length);
    const open = new Set(["", ...folders]);
    const repositories = [
      { id: repository, files: open, libraries: new Set(folders) },
    ];
    const sidebar = { shown: true, scrollTop: () => 0, repositories };
    const saved = viewStateOf(viewOf(noTabs, { sidebar }));
    const kept = folders.slice(dropped);
    expect(saved.sidebar.repositories).toEqual({
      [repository]: {
        files: openTree(...kept),
        libraries: { open: false, folders: kept },
      },
    });
    expect(viewState.parse(saved)).toEqual(saved);
  },
);

test("a repository with nothing open isn't saved", () => {
  const nothing = { id: repository, files: new Set(), libraries: new Set() };
  const sidebar = {
    shown: true,
    scrollTop: () => 0,
    repositories: [nothing as View["sidebar"]["repositories"][number]],
  };
  expect(viewStateOf(viewOf(noTabs, { sidebar }))).toEqual(nothingOpen);
});

test.each([
  ["not touched", undefined, ["", "src", "docs"]],
  ["opened", ["", "lib"], ["", "src", "docs", "lib"]],
  ["opened and closed", [], ["src", "docs"]],
])(
  "folders of a tree that was %s before the state came join its own",
  (_, now, expected) => {
    const joined = joinedFolders(openTree("src", "docs"), now && new Set(now));
    expect([...joined].sort()).toEqual([...expected].sort());
  },
);

const before = restored(
  viewStateOf(
    viewOf(openTemporary(opened("a.py"), { repository, path: "b.py" }), {
      history: { spots: [spot("a.py"), spot("c.py")], at: 0 },
      spotOf: ({ path }) => spot(path, 7),
    }),
  ),
);

test("tabs opened before the state came are added to it", () => {
  expect(joinedTabs(before.tabs, noTabs)).toEqual(before.tabs);
  const two = openTemporary(opened("d.py"), { repository, path: "e.py" });
  const selected = tabId({ repository, path: "d.py" });
  const now = joinedTabs(before.tabs, { ...two, selected });
  expect(pathsOf(now.tabs)).toEqual(["a.py", "e.py", "d.py"]);
  expect(now.selected).toBe(selected);
});

test("the ways from what was opened meanwhile stay, and lead back to what was restored", () => {
  expect(joinedHistory(before, noHistory)).toEqual(before.history);
  const now = joinedHistory(before, {
    spots: [spot("d.py"), spot("e.py"), spot("f.py")],
    at: 1,
  });
  expect(pathsOf(now.spots.map(({ place }) => place))).toEqual([
    "a.py",
    "b.py",
    "d.py",
    "e.py",
    "f.py",
  ]);
  expect(now.at).toBe(3);
  const first = { spots: [spot("d.py")], at: 0 };
  expect(joinedHistory(restored(nothingOpen), first)).toEqual(first);
});

test("a way forward from what was opened meanwhile replaces the one that was restored", () => {
  const spots = [spot("a.py"), spot("b.py"), spot("c.py")];
  const saved = {
    ...restored(nothingOpen),
    history: { spots, at: 1 },
  };
  const now = { spots: [spot("b.py"), spot("d.py")], at: 0 };
  expect(joinedHistory(saved, now)).toEqual({
    spots: [spot("a.py"), spot("b.py"), spot("d.py")],
    at: 1,
  });
});

test.each([
  [MOST_SAVED_PLACES - 3, 0],
  [MOST_SAVED_PLACES - 2, 0],
  [MOST_SAVED_PLACES - 1, 1],
])(
  "of %i places and those visited meanwhile, the first %i are dropped",
  (count, dropped) => {
    const spots = Array.from({ length: count }, (_, at) => spot(`${at}.py`));
    const saved = {
      ...restored(nothingOpen),
      history: { spots, at: count - 1 },
    };
    const now = { spots: [spot("d.py"), spot("e.py")], at: 0 };
    expect(joinedHistory(saved, now)).toEqual({
      spots: [...spots.slice(dropped), ...now.spots],
      at: count - dropped,
    });
  },
);
