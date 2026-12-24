import { expect, test } from "vitest";
import {
  closeTab,
  noTabs,
  type OpenFile,
  openLasting,
  openTemporary,
  tabsIn,
} from "../ui/state/tabs.ts";

const client: OpenFile = { repository: "shared", path: "src/client.py" };
const report: OpenFile = { repository: "shared", path: "src/report.py" };
const settings: OpenFile = { repository: "shared", path: "pyproject.toml" };
const otherSettings: OpenFile = { ...settings, repository: "svc-live" };

const lasting = [client, report, settings].reduce(openLasting, noTabs);
const paths = ({ tabs }: typeof noTabs) => tabs.map(({ path }) => path);
const selected = (state: typeof noTabs) =>
  state.tabs.find(({ id }) => id === state.selected);
const idOf = (state: typeof noTabs, file: OpenFile) =>
  state.tabs.find(
    ({ repository, path }) =>
      repository === file.repository && path === file.path,
  )?.id ?? "none";

test("a temporary tab is replaced, in its place, by the next", () => {
  const first = openLasting(openTemporary(noTabs, client), settings);
  const next = openTemporary(first, report);
  expect(paths(next)).toEqual([report.path, settings.path]);
  expect(selected(next)).toMatchObject({ ...report, lasting: false });
});

test("a lasting file opens beside the temporary tab", () => {
  const state = openLasting(openTemporary(noTabs, client), report);
  expect(paths(state)).toEqual([client.path, report.path]);
  expect(state.tabs.map((tab) => tab.lasting)).toEqual([false, true]);
  expect(selected(state)).toMatchObject(report);
});

test("a file that has a tab selects it, and its tab stays lasting", () => {
  const state = openTemporary(lasting, client);
  expect(state.tabs).toEqual(lasting.tabs);
  expect(selected(state)).toMatchObject({ ...client, lasting: true });
});

test("a lasting open keeps the file's temporary tab", () => {
  const state = openLasting(openTemporary(noTabs, client), client);
  expect(state.tabs).toHaveLength(1);
  expect(selected(state)).toMatchObject({ ...client, lasting: true });
});

test("one path in two repositories is two tabs", () => {
  const state = openLasting(lasting, otherSettings);
  expect(state.tabs).toHaveLength(4);
  expect(selected(state)).toMatchObject(otherSettings);
});

test("closing the selected tab selects the next, or else the one before", () => {
  const onClient = openTemporary(lasting, client);
  expect(selected(closeTab(onClient, idOf(onClient, client)))).toMatchObject(
    report,
  );
  const onReport = openTemporary(lasting, report);
  const next = closeTab(onReport, idOf(onReport, report));
  expect(selected(next)).toMatchObject(settings);
  const before = closeTab(next, idOf(next, settings));
  expect(selected(before)).toMatchObject(client);
  expect(closeTab(before, idOf(before, client))).toEqual(noTabs);
});

test("closing another tab keeps the selected one", () => {
  const state = closeTab(lasting, idOf(lasting, client));
  expect(paths(state)).toEqual([report.path, settings.path]);
  expect(selected(state)).toMatchObject(settings);
});

test("closing a tab that isn't open changes nothing", () => {
  expect(closeTab(lasting, "none")).toEqual(lasting);
});

test("an unlinked repository's tabs are closed", () => {
  const state = openLasting(lasting, otherSettings);
  expect(tabsIn(state, ["shared", "svc-live"])).toEqual(state);
  expect(selected(tabsIn(state, ["shared"]))).toMatchObject(settings);
  expect(paths(tabsIn(state, ["shared"]))).toEqual(paths(lasting));
  expect(tabsIn(state, [])).toEqual(noTabs);
});
