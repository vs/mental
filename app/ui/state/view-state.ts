import {
  MOST_SAVED_TABS,
  type OpenFile,
  type SavedPlace,
  type ViewState,
} from "../../host/contract.ts";
import { type History, latest, type Spot, visit } from "./history.ts";
import {
  openLasting,
  openTemporary,
  type Tab,
  type TabsState,
  tabId,
} from "./tabs.ts";

/** What a workspace has open, and the ways back and forward from there. */
export interface View {
  tabs: TabsState;
  history: History;
  spotOf: (file: OpenFile) => Spot;
}

export interface Restored extends Omit<View, "spotOf"> {
  /** Where each tab was left. */
  spots: Spot[];
}

export const nothingOpen: ViewState = {
  format: 1,
  tabs: [],
  active: null,
  history: { places: [], at: -1 },
};

/** Of more tabs than a state holds, the oldest are left out, never the open one. */
export function viewStateOf({ tabs, history, spotOf }: View): ViewState {
  const { selected } = tabs;
  const excess = tabs.tabs.length - MOST_SAVED_TABS;
  const oldest = tabs.tabs
    .filter(({ id }) => id !== selected)
    .slice(0, Math.max(excess, 0));
  const kept = tabs.tabs.filter((tab) => !oldest.includes(tab));
  const active = kept.findIndex(({ id }) => id === selected);
  return {
    format: 1,
    tabs: kept.map((tab) => ({
      ...savedPlaceOf(spotOf(tab)),
      lasting: tab.lasting,
    })),
    active: active === -1 ? null : active,
    history: { places: history.spots.map(savedPlaceOf), at: history.at },
  };
}

function savedPlaceOf(spot: Spot): SavedPlace {
  const { place, anchor, scrollTop, installedCopy } = spot;
  return {
    ...place,
    ...(anchor && { anchor }),
    // While it bounces at its top, a view on macOS is scrolled above it.
    ...(scrollTop !== undefined && { scrollTop: Math.max(scrollTop, 0) }),
    ...(installedCopy && { installedCopy }),
  };
}

export function restored(state: ViewState): Restored {
  const tabs = state.tabs.map(
    ({ repository, path, lasting }): Tab => ({
      id: tabId({ repository, path }),
      repository,
      path,
      lasting,
      waits: true,
    }),
  );
  const { places, at } = state.history;
  return {
    tabs: { tabs, selected: tabs[state.active ?? -1]?.id },
    history: { spots: places.map(spotFrom), at },
    spots: state.tabs.map(({ lasting: _, ...place }) => spotFrom(place)),
  };
}

function spotFrom(saved: SavedPlace): Spot {
  const { anchor, scrollTop, installedCopy, ...place } = saved;
  return { place, anchor, scrollTop, installedCopy };
}

/** What was opened before the state came, as if it was opened after it. */
export function joinedTabs(before: TabsState, now: TabsState): TabsState {
  const { tabs, selected } = now.tabs.reduce(
    (held, tab) => (tab.lasting ? openLasting : openTemporary)(held, tab),
    before,
  );
  return { tabs, selected: now.selected ?? selected };
}

/**
 * The ways back lead over the tab that was open. A way forward from what was
 * opened is newer than one that was saved, so it takes its place.
 */
export function joinedHistory(before: Restored, now: History): History {
  const { selected } = before.tabs;
  const left = before.spots.find(({ place }) => tabId(place) === selected);
  const { spots, at } = now.spots
    .slice(0, now.at + 1)
    .reduce(
      (held, to, index) => visit(held, index === 0 ? left : undefined, to),
      before.history,
    );
  const after = now.spots.slice(now.at + 1);
  return after.length === 0
    ? { spots, at }
    : latest([...spots.slice(0, at + 1), ...after], at);
}
