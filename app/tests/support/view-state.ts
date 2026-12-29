import * as fc from "fast-check";
import type { SavedTab, SavedTree, ViewState } from "../../host/contract.ts";

export function savedTab(repository: string, path: string): SavedTab {
  return { repository, path, line: 0, column: 0, scrollTop: 0, lasting: true };
}

export const closedSidebar: ViewState["sidebar"] = {
  shown: true,
  scrollTop: 0,
  repositories: {},
};

/** These folders of a tree that is open itself. */
export const openTree = (...folders: string[]): SavedTree => ({
  open: true,
  folders,
});

/** These tabs with the first one active, and all else as it is at first. */
export function stateOf(tabs: SavedTab[]): ViewState {
  return {
    format: 1,
    tabs,
    active: tabs.length === 0 ? null : 0,
    history: { places: [], at: -1 },
    sidebar: closedSidebar,
    sourceHasFocus: false,
  };
}

const count = fc.nat({ max: 1_000_000 });
const point = fc.record({ line: count, column: count });
const path = fc.oneof(
  fc.string({ unit: "grapheme" }).filter((path) => !path.includes("\0")),
  fc.constantFrom("name\udce9.py", "/lib/a b.py", ""),
);
const place = fc.record({
  repository: fc.uuid(),
  path,
  line: count,
  column: count,
});
const scrollTop = fc.double({ min: 0, max: 1e9, noNaN: true }).map(Math.abs);
const spot = fc
  .tuple(
    place,
    fc.record(
      {
        anchor: point,
        scrollTop,
        view: fc.constantFrom("page" as const, "source" as const),
        topLine: scrollTop,
        installedCopy: place,
      },
      { requiredKeys: ["view"] },
    ),
  )
  .map(([at, more]) => ({
    ...at,
    ...more,
    // Of a Markdown file alone.
    ...(more.view === "page" && { path: `${at.path}.md` }),
  }));

const tree: fc.Arbitrary<SavedTree> = fc.record({
  open: fc.boolean(),
  folders: fc.uniqueArray(path.filter((folder) => folder !== "")),
});
/** Of a repository with nothing open, the page saves nothing. */
const hasOpen = ({ open, folders }: SavedTree) => open || folders.length > 0;
const sidebar: fc.Arbitrary<ViewState["sidebar"]> = fc.record({
  shown: fc.boolean(),
  scrollTop,
  repositories: fc.dictionary(
    fc.uuid(),
    fc
      .record({ files: tree, libraries: tree })
      .filter(({ files, libraries }) => hasOpen(files) || hasOpen(libraries)),
    { noNullPrototype: true },
  ),
});

/** Any state that the page may save. */
export const savedStates: fc.Arbitrary<ViewState> = fc
  .record({
    tabs: fc.uniqueArray(
      fc.tuple(spot, fc.boolean()).map(([at, lasting]) => ({ ...at, lasting })),
      { selector: ({ repository, path }) => `${repository}:${path}` },
    ),
    places: fc.array(spot),
    active: fc.nat(),
    at: fc.nat(),
    rest: fc.record({ sidebar, sourceHasFocus: fc.boolean() }),
  })
  .map(({ tabs, places, active, at, rest }) => ({
    format: 1,
    tabs,
    active: tabs.length === 0 ? null : active % tabs.length,
    history: { places, at: (at % (places.length + 1)) - 1 },
    ...rest,
  }));
