import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import { lineAround } from "../desktop/navigation/line.ts";
import {
  planUsages,
  type WorkspaceFacts,
} from "../desktop/navigation/plan-usages.ts";
import { Collected } from "../desktop/navigation/usages.ts";
import {
  type Location,
  locations,
  readAnswer,
} from "../desktop/servers/messages.ts";
import type { Link, Usage } from "../host/contract.ts";
import {
  mergeUsages,
  type UsageRow,
  usageAfterKey,
  usageRows,
} from "../ui/state/usages.ts";

const link = (from: string, to: string): Link => ({ from, to });
const facts = (some: Partial<WorkspaceFacts>): WorkspaceFacts => ({
  links: [],
  installed: new Map(),
  unsearched: new Set(),
  ...some,
});
const inShared = {
  repository: "shared",
  path: "src/shared/client.py",
  line: 0,
  column: 6,
};
const { repository, path } = inShared;
const direct = (asked: string, file = { repository, path }) => ({
  repository: asked,
  file,
  match: "exact",
});
const copy = (path: string, isSame = false) => ({ path, isSame });
const inCopy = (
  asked: string,
  copy: string,
  match: Usage["match"] = "copy",
) => ({
  repository: asked,
  file: { repository: asked, path: copy },
  match,
});

describe("the usages of an added repository's name", () => {
  test("are asked of it, then of what depends on it, nearest first", () => {
    const links = [
      link("app", "service"),
      link("service", "shared"),
      link("shared", "base"),
      link("other", "base"),
    ];
    expect(planUsages(inShared, facts({ links }))).toEqual([
      direct("shared"),
      direct("service"),
      direct("app"),
    ]);
  });

  test("are asked at the copy where one is installed, each of several", () => {
    const links = [link("a", "shared"), link("b", "shared")];
    const installed = new Map([
      ["a", [copy("/a/shared/client.py", true), copy("/a/old/client.py")]],
      ["b", []],
    ]);
    expect(planUsages(inShared, facts({ links, installed }))).toEqual([
      direct("shared"),
      inCopy("a", "/a/shared/client.py"),
      inCopy("a", "/a/old/client.py"),
      direct("b"),
    ]);
  });

  test("aren't asked of one that can't be", () => {
    const links = [link("a", "shared"), link("b", "a")];
    const unsearched = new Set(["a"]);
    expect(planUsages(inShared, facts({ links, unsearched }))).toEqual([
      direct("shared"),
      direct("b"),
    ]);
  });
});

test("the usages of a library's name are asked of each that has the library", () => {
  const inLibrary = { ...inShared, repository: "b", path: "/lib/1.0/a.rs" };
  const installed = new Map([
    ["a", [copy("/a/lib/1.0/a.rs", true)]],
    ["b", [copy("/lib/1.0/a.rs", true)]],
    ["c", [copy("/lib/0.9/a.rs")]],
    ["none", []],
    ["lost", [copy("/lib/1.0/a.rs", true)]],
  ]);
  const unsearched = new Set(["lost"]);
  const links = [link("none", "b")];
  expect(
    planUsages(inLibrary, facts({ installed, links, unsearched })),
  ).toEqual([
    direct("b", { repository: "b", path: "/lib/1.0/a.rs" }),
    direct("a", { repository: "a", path: "/a/lib/1.0/a.rs" }),
    inCopy("c", "/lib/0.9/a.rs", "name"),
  ]);
});

const usage = (
  some: Partial<Usage["place"]>,
  match: Usage["match"] = "exact",
): Usage => ({
  place: { repository: "a", path: "a.py", line: 0, column: 0, ...some },
  line: match,
  name: { from: 0, to: 4 },
  match,
});

test("found usages are grouped by repository and file as they came, sorted in a file", () => {
  const later = usage({ line: 4 });
  const other = usage({ repository: "b" });
  const same = usage({ line: 1, column: 9 });
  const earlier = usage({ line: 1, column: 2 });
  const second = usage({ path: "0.py" });
  const groups = mergeUsages([later, other, same, second, earlier]);
  expect(groups).toEqual([
    {
      repository: "a",
      files: [
        { path: "a.py", usages: [earlier, same, later] },
        { path: "0.py", usages: [second] },
      ],
    },
    { repository: "b", files: [{ path: "a.py", usages: [other] }] },
  ]);
});

test.each([
  ["first", [usage({}), usage({}, "copy")]],
  ["last", [usage({}, "name"), usage({})]],
])("an exact one that comes %s counts before another", (_, found) => {
  expect(mergeUsages(found)).toEqual([
    { repository: "a", files: [{ path: "a.py", usages: [usage({})] }] },
  ]);
});

const places = fc.record({
  repository: fc.constantFrom("a", "b", "__proto__"),
  path: fc.constantFrom("a.py", "b/a.py", "constructor"),
  line: fc.nat(3),
  column: fc.nat(3),
});

const matches = fc.constantFrom<Usage["match"][]>("exact", "copy", "name");

test("found usages are each listed once, whatever comes in which order", async () => {
  await fc.assert(
    fc.property(fc.array(fc.tuple(places, matches)), (given) => {
      const found = given.map(([place, match]) => usage(place, match));
      const listed = mergeUsages(found).flatMap(({ repository, files }) =>
        files.flatMap(({ path, usages }) => {
          const order = usages.map(
            ({ place }) => place.line * 10 + place.column,
          );
          expect(order).toEqual(order.toSorted((a, b) => a - b));
          for (const { place } of usages) {
            expect(place).toMatchObject({ repository, path });
          }
          return usages;
        }),
      );
      const keys = listed.map(({ place }) => JSON.stringify(place)).sort();
      const all = found.map(({ place }) => JSON.stringify(place));
      expect(keys).toEqual([...new Set(all)].sort());
      for (const { place, match } of listed) {
        const same = found.filter(
          (each) => JSON.stringify(each.place) === JSON.stringify(place),
        );
        const isExact = same.some((each) => each.match === "exact");
        expect(match).toBe(isExact ? "exact" : same[0]?.match);
      }
    }),
  );
});

describe("what a search has collected", () => {
  const collect = (most: number) => {
    const told: Usage[][] = [];
    const collected = new Collected(most, (usages) => told.push(usages));
    return { collected, told };
  };

  test("is told again only when an exact one comes after another", () => {
    const { collected, told } = collect(10);
    const exact = usage({});
    const inCopy = usage({}, "copy");
    const byName = usage({}, "name");
    for (const each of [inCopy, inCopy, byName, exact, exact, inCopy, byName]) {
      expect(collected.add([each])).toBe(0);
    }
    expect(told).toEqual([[inCopy], [exact]]);
  });

  test("takes no more room when it is told again", () => {
    const { collected, told } = collect(2);
    const [first, second, third] = [0, 1, 2].map((line) => usage({ line }));
    collected.add([usage({}, "copy")]);
    collected.add([first as Usage]);
    expect(collected.isFullWith(0)).toBe(false);
    expect(collected.isFullWith(1)).toBe(true);
    expect(collected.add([second as Usage, third as Usage])).toBe(1);
    expect(told.flat()).toHaveLength(3);
  });
});

describe("the line of a usage", () => {
  const cut = (line: string, from: number, to: number) => {
    const { line: text, name } = lineAround(line, from, to);
    return [
      text.slice(0, name.from),
      text.slice(name.from, name.to),
      text.slice(name.to),
    ];
  };

  test("has no indent, and marks the name after an emoji", () => {
    const line = "\t  x = '🐍' + name  ";
    const from = line.indexOf("name");
    expect(cut(line, from, from + 4)).toEqual(["x = '🐍' + ", "name", ""]);
  });

  test("keeps a name that is in its indent or beyond its end", () => {
    expect(cut("    ", 2, 3)).toEqual(["", " ", ""]);
    expect(cut("ab", 1, 9)).toEqual(["a", "b", ""]);
  });

  test("shows 24 characters before a name and 200 from its start", () => {
    const line = (before: number, after: number) =>
      `${"<".repeat(before)}name${">".repeat(after)}`;
    expect(cut(line(24, 196), 24, 28)).toEqual([
      "<".repeat(24),
      "name",
      ">".repeat(196),
    ]);
    expect(cut(line(25, 197), 25, 29)).toEqual([
      `…${"<".repeat(24)}`,
      "name",
      `${">".repeat(196)}…`,
    ]);
    const long = "n".repeat(500);
    expect(cut(long, 0, 500)).toEqual(["", "n".repeat(200), "…"]);
  });

  test("is well formed and short, and holds the name's start", async () => {
    await fc.assert(
      fc.property(
        fc.string({ unit: "binary", maxLength: 700 }),
        fc.nat(700),
        fc.nat(700),
        (text, one, other) => {
          const from = Math.min(one, other, text.length);
          const to = Math.max(one, other);
          const { line, name } = lineAround(text, from, to);
          expect(line.isWellFormed()).toBe(true);
          expect(line.length).toBeLessThanOrEqual(226);
          expect(name.from).toBeLessThanOrEqual(name.to);
          expect(name.to).toBeLessThanOrEqual(line.length);
        },
      ),
    );
  });
});

const isPlaced = ({ uri, range: { start, end } }: Location) =>
  typeof uri === "string" &&
  [start.line, start.character, end.line, end.character].every(
    (each) => Number.isInteger(each) && each >= 0,
  );

test("what a server answers is places the app can read, or a failure that names it", async () => {
  const position = fc.record({
    line: fc.oneof(fc.nat(), fc.double(), fc.constant(-1)),
    character: fc.oneof(fc.nat(), fc.string()),
  });
  const almost = fc.record(
    {
      uri: fc.oneof(fc.webUrl(), fc.integer()),
      range: fc.record(
        { start: position, end: position },
        { requiredKeys: [] },
      ),
    },
    { requiredKeys: [] },
  );
  await fc.assert(
    fc.property(
      fc.oneof(fc.jsonValue(), almost, fc.array(almost), fc.constant(null)),
      (answer) => {
        let read: Location[] = [];
        try {
          read = readAnswer("ty", "usages", locations, answer);
        } catch (error) {
          expect(String(error)).toContain("ty answers usages in a way");
        }
        expect(read.every(isPlaced)).toBe(true);
      },
    ),
  );
});

const marked = (match: Usage["match"]) =>
  match === "exact" ? "" : ` ${match}`;
function shown(row: UsageRow): string {
  if (row.kind === "repository") return `${row.repository} ${row.count}`;
  if (row.kind === "file") return `${row.path}${marked(row.match)}`;
  const { path, line } = row.usage.place;
  return `${row.position} ${path}:${line}${marked(row.match)}`;
}

test("the rows of the list are each repository, its files and their usages", () => {
  const rows = usageRows(
    mergeUsages([
      usage({}),
      usage({ line: 1 }, "copy"),
      usage({ line: 2 }, "name"),
      usage({ path: "b.py" }, "copy"),
      usage({ path: "b.py", line: 1 }, "copy"),
      usage({ path: "c.py" }, "name"),
      usage({ repository: "b" }),
    ]),
  );
  expect(rows.map(shown)).toEqual([
    "a 6",
    "a.py",
    "1 a.py:0",
    "2 a.py:1 copy",
    "3 a.py:2 name",
    "b.py copy",
    "4 b.py:0",
    "5 b.py:1",
    "c.py name",
    "6 c.py:0",
    "b 1",
    "a.py",
    "7 a.py:0",
  ]);
  expect(new Set(rows.map(({ key }) => key)).size).toBe(rows.length);
});

test.each([
  [2, "ArrowDown", 3],
  [3, "ArrowDown", 6],
  [6, "ArrowDown", 6],
  [6, "ArrowUp", 3],
  [2, "ArrowUp", 2],
  [2, "PageDown", 6],
  [6, "PageUp", 2],
  [3, "Home", 2],
  [3, "End", 6],
  [3, "a", undefined],
])("from row %i, %s goes to %s", (from, key, to) => {
  const rows = usageRows(
    mergeUsages([usage({}), usage({ line: 1 }), usage({ repository: "b" })]),
  );
  expect(usageAfterKey(rows, from, key, 2)).toBe(to);
});

test("the rows of the list have none to go to while there is no usage", () => {
  expect(usageAfterKey([], -1, "ArrowDown", 2)).toBeUndefined();
});
