export interface OpenFile {
  repository: string;
  path: string;
}

export interface Tab extends OpenFile {
  id: string;
  /** The next file opened with one click takes the place of a tab that isn't. */
  lasting: boolean;
}

export interface TabsState {
  tabs: Tab[];
  selected: string | undefined;
}

export const noTabs: TabsState = { tabs: [], selected: undefined };

export function tabId({ repository, path }: OpenFile): string {
  return `${repository}:${path}`;
}

export function openTemporary(state: TabsState, file: OpenFile): TabsState {
  const id = tabId(file);
  if (state.tabs.some((tab) => tab.id === id)) {
    return { ...state, selected: id };
  }
  const { repository, path } = file;
  const opened = { id, repository, path, lasting: false };
  const replaced = state.tabs.findIndex(({ lasting }) => !lasting);
  return {
    tabs:
      replaced === -1
        ? [...state.tabs, opened]
        : state.tabs.with(replaced, opened),
    selected: id,
  };
}

export function openLasting(state: TabsState, file: OpenFile): TabsState {
  const id = tabId(file);
  const { repository, path } = file;
  const opened = { id, repository, path, lasting: true };
  const held = state.tabs.findIndex((tab) => tab.id === id);
  return {
    tabs: held === -1 ? [...state.tabs, opened] : state.tabs.with(held, opened),
    selected: id,
  };
}

export function closeTab(state: TabsState, id: string): TabsState {
  const closed = state.tabs.findIndex((tab) => tab.id === id);
  const tabs = state.tabs.filter((tab) => tab.id !== id);
  if (state.selected !== id) return { ...state, tabs };
  return { tabs, selected: (tabs[closed] ?? tabs.at(-1))?.id };
}

/** Closes the tabs of every repository that isn't in `repositories`. */
export function tabsIn(state: TabsState, repositories: string[]): TabsState {
  return state.tabs
    .filter(({ repository }) => !repositories.includes(repository))
    .reduce((left, { id }) => closeTab(left, id), state);
}

export function fileName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}
