import { expect, test } from "vitest";
import { snapshotOf } from "../../tests/reference.js";
import { search as searchNodes } from "./search.js";
import { index, type Key, type Store } from "./store.js";

function search(store: Store, query: string, limit: number): Key[] {
  return searchNodes(store, query, limit).map((node) => node.key);
}

const store = index(snapshotOf("report-jobs"));
const UNIT = "reports/unit:reports";

test("f11_search_finds_commit", () => {
  const found = search(store, "commit", 10);
  expect(found.slice(0, 5)).toContain(
    `${UNIT}/site:app-tasks-generate-report-callee-s-commit-0`,
  );
  expect(found[0]).toBe(
    `${UNIT}/pin:sqlalchemy#target:sqlalchemy.orm.session:Session.commit`,
  );
  expect(found.slice(0, 4).every((key) => key.endsWith("commit"))).toBe(true);
});

test("search ignores case, keeps to the limit and finds labels", () => {
  expect(search(store, "COMMIT", 10)).toEqual(search(store, "commit", 10));
  expect(search(store, "commit", 2)).toHaveLength(2);
  expect(search(store, "expire_on_commit", 10)).toEqual([
    `${UNIT}/site:app-db-callee-sessionmaker`,
  ]);
});

test("a key that holds the query comes after the labels that do", () => {
  const found = search(store, "pin:sqlalchemy", 100);
  expect(found[0]).toBe(`${UNIT}/pin:sqlalchemy`);
  expect(
    found
      .slice(1)
      .every((key) => key.startsWith(`${UNIT}/pin:sqlalchemy#target:`)),
  ).toBe(true);
  expect(found.length).toBeGreaterThan(1);
});

test("a query is matched as text, not as a pattern", () => {
  expect(search(store, "s.commit()", 10)).toHaveLength(6);
  expect(search(store, ".*", 10)).toEqual([]);
});

test("an empty query or no match finds nothing", () => {
  expect(search(store, "", 10)).toEqual([]);
  expect(search(store, "   ", 10)).toEqual([]);
  expect(search(store, "zzz-nothing", 10)).toEqual([]);
});
