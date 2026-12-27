import * as fc from "fast-check";
import type { SavedTab, ViewState } from "../../host/contract.ts";

export function savedTab(repository: string, path: string): SavedTab {
  return { repository, path, line: 0, column: 0, scrollTop: 0, lasting: true };
}

/** These tabs with the first one active, and nowhere to go back to. */
export function stateOf(tabs: SavedTab[]): ViewState {
  return {
    format: 1,
    tabs,
    active: tabs.length === 0 ? null : 0,
    history: { places: [], at: -1 },
  };
}

const count = fc.nat({ max: 1_000_000 });
const point = fc.record({ line: count, column: count });
const place = fc.record({
  repository: fc.uuid(),
  path: fc.oneof(
    fc.string({ unit: "grapheme" }).filter((path) => !path.includes("\0")),
    fc.constantFrom("name\udce9.py", "/lib/a b.py", ""),
  ),
  line: count,
  column: count,
});
const spot = fc
  .tuple(
    place,
    fc.record(
      {
        anchor: point,
        scrollTop: fc.double({ min: 0, max: 1e9, noNaN: true }).map(Math.abs),
        installedCopy: place,
      },
      { requiredKeys: [] },
    ),
  )
  .map(([at, more]) => ({ ...at, ...more }));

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
  })
  .map(({ tabs, places, active, at }) => ({
    format: 1,
    tabs,
    active: tabs.length === 0 ? null : active % tabs.length,
    history: { places, at: (at % (places.length + 1)) - 1 },
  }));
