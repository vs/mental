import * as fc from "fast-check";
import { expect, test } from "vitest";
import {
  closeTab,
  noTabs,
  type OpenFile,
  openLasting,
  openTemporary,
  shortDetail,
  keepTabs,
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

test("only the tabs that are kept stay", () => {
  const state = openLasting(lasting, otherSettings);
  const inShared = ({ repository }: OpenFile) => repository === "shared";
  expect(keepTabs(state, () => true)).toEqual(state);
  expect(selected(keepTabs(state, inShared))).toMatchObject(settings);
  expect(paths(keepTabs(state, inShared))).toEqual(paths(lasting));
  expect(keepTabs(state, () => false)).toEqual(noTabs);
});

const deep = "a_long_folder/another_long_folder";
const longName = "n".repeat(60);

test.each([
  ["at the start", `/one/${deep}`, [`/two/${deep}`], "/one/…"],
  [
    "in the middle",
    `/${deep}/one/${deep}`,
    [`/${deep}/two/${deep}`],
    "…/one/…",
  ],
  ["at the end", `/${deep}/one`, [`/${deep}/two`], "…/one"],
  ["by a folder more", `/${deep}/one`, [`/${deep}/one/two`], "…/one"],
  [
    "by a folder less at the start",
    `/${deep}/one`,
    [`/x/${deep}/one`],
    "/a_long_folder/…",
  ],
  ["by a longer name", `/${deep}/a/b/c`, [`/${deep}/a-old/b/c`], "…/a/b/…"],
  [
    "late in a long name",
    `/${longName}1/src`,
    [`/${longName}2/src`],
    "…nnnnnnnnnnnn1/…",
  ],
  [
    "from each other tab",
    `/${deep}/a/b`,
    [`/${deep}/a/c`, `/${deep}/c/b`],
    "…/a/b",
  ],
  ["only as a whole", `/${deep}`, [`/${deep}/x`, `/x/${deep}`], `/${deep}`],
])("a long detail that differs %s shows where", (_, detail, others, shown) => {
  expect(shortDetail(detail, others)).toBe(shown);
});

test("a detail of 32 characters is shown whole, a longer one is not", () => {
  const longest = `/${"a".repeat(14)}/${"b".repeat(16)}`;
  expect(shortDetail(longest, ["/c"])).toBe(longest);
  expect(shortDetail(`${longest}b`, ["/c"])).toBe(`/${"a".repeat(14)}/…`);
});

test("two details never look the same", async () => {
  const folder = fc.constantFrom("a", "ab", "b", longName, `${longName}é😀`);
  const path = fc
    .array(folder, { minLength: 1, maxLength: 8 })
    .map((folders) => `/${folders.join("/")}`);
  await fc.assert(
    fc.property(fc.uniqueArray(path, { minLength: 2 }), (details) => {
      const shown = details.map((detail) =>
        shortDetail(
          detail,
          details.filter((other) => other !== detail),
        ),
      );
      expect(new Set(shown).size).toBe(details.length);
    }),
  );
});
