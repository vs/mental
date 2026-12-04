import fc from "fast-check";
import { expect, test } from "vitest";
import { snapshotOf } from "../../tests/reference.js";
import { index } from "./store.js";
import {
  focusOn,
  fromUrl,
  initialView,
  toggle,
  toUrl,
  type ViewState,
} from "./view.js";

const store = index(snapshotOf("report-jobs"));
const UNIT = "reports/unit:reports";
const TASKS = `${UNIT}#file:src/app/tasks.py`;
const COMMIT = `${UNIT}/site:app-tasks-generate-report-callee-s-commit-0`;

test("a project opens on its build units", () => {
  expect(initialView(store)).toEqual({
    focus: "reports",
    open: new Set(["reports", UNIT]),
    trace: null,
  });
});

test("f11_focus_opens_ancestors", () => {
  const view = focusOn(initialView(store), store, COMMIT);
  expect(view.focus).toBe(COMMIT);
  expect([...view.open].sort()).toEqual(["reports", UNIT, TASKS].sort());
  expect(view.open.has(COMMIT)).toBe(false);
  expect(focusOn(view, store, "missing")).toBe(view);
});

test("toggle opens and closes one node", () => {
  const view = initialView(store);
  const opened = toggle(view, TASKS);
  expect(opened.open.has(TASKS)).toBe(true);
  expect(toggle(opened, TASKS).open.has(TASKS)).toBe(false);
  expect(view.open.has(TASKS)).toBe(false);
});

test("a URL names the focus, the open nodes and the trace", () => {
  const view: ViewState = {
    focus: COMMIT,
    open: new Set([TASKS, UNIT]),
    trace: "up",
  };
  const url = toUrl(view);
  expect(url.startsWith("#")).toBe(true);
  expect(fromUrl(url, store)).toEqual({ view, gone: null });
  expect(toUrl({ ...view, open: new Set([UNIT, TASKS]) })).toBe(url);
});

test("f11_url_round_trips", () => {
  const keys = [...store.children(UNIT), ...store.children(TASKS)]
    .map((node) => node.key)
    .concat(["reports", UNIT]);
  fc.assert(
    fc.property(
      fc.constantFrom(...keys),
      fc.uniqueArray(fc.constantFrom(...keys)),
      fc.constantFrom<ViewState["trace"]>("up", "down", null),
      (focus, open, trace) => {
        const view: ViewState = { focus, open: new Set(open), trace };
        expect(fromUrl(toUrl(view), store)).toEqual({ view, gone: null });
      },
    ),
  );
});

test("f11_stale_focus_falls_back", () => {
  const gone = `${UNIT}/site:app-tasks-gone`;
  expect(
    fromUrl(toUrl({ focus: gone, open: new Set(), trace: null }), store),
  ).toEqual({
    view: { focus: UNIT, open: new Set(["reports"]), trace: null },
    gone,
  });
  const goneFile = `${UNIT}#file:src/app/gone.py`;
  expect(
    fromUrl(`#focus=${encodeURIComponent(goneFile)}`, store).view.focus,
  ).toBe(UNIT);
  expect(fromUrl("#focus=elsewhere%2Funit%3Ax", store)).toEqual({
    view: { focus: "reports", open: new Set(), trace: null },
    gone: "elsewhere/unit:x",
  });
});

test("an empty or odd URL opens the project as at first", () => {
  for (const hash of ["", "#", "#trace=sideways", "#open=missing"]) {
    expect(fromUrl(hash, store)).toEqual({
      view: initialView(store),
      gone: null,
    });
  }
});
