import * as fc from "fast-check";
import { expect, test, vi } from "vitest";
import { shownName } from "../host/raw-name.ts";
import {
  type Row,
  rowAfterKey,
  rowOf,
  toggled,
  treeRows,
} from "../ui/state/tree.ts";
import { git, trackAndWrite } from "./support/git.ts";
import { REAL_SYSTEM_MS, SYSTEM_WAIT } from "./support/limits.ts";
import { makeWork } from "./support/work-folder.ts";

const paths = [
  "README.md",
  "src/shared/client.py",
  "src/shared/report.py",
  "tests/test_client.py",
  "uv.lock",
];
const none: ReadonlySet<string> = new Set();
const all = { has: () => true };
const outline = (rows: Row[]) =>
  rows.map(({ level, name }) => `${"  ".repeat(level - 1)}${name}`);

test("folders come first, and what is closed is left out", () => {
  expect(outline(treeRows(paths, none))).toEqual([
    "src/shared",
    "tests",
    "README.md",
    "uv.lock",
  ]);
  expect(outline(treeRows(paths, new Set(["src/shared"])))).toEqual([
    "src/shared",
    "  client.py",
    "  report.py",
    "tests",
    "README.md",
    "uv.lock",
  ]);
});

test("a row says where it stands beside its siblings", () => {
  const [folder, first, second] = treeRows(paths, new Set(["src/shared"]));
  expect(folder).toEqual({
    kind: "folder",
    path: "src/shared",
    name: "src/shared",
    level: 1,
    position: 1,
    size: 4,
    open: true,
  });
  expect(first).toMatchObject({ kind: "file", position: 1, size: 2 });
  expect(second).toMatchObject({ path: "src/shared/report.py", position: 2 });
});

test("a folder is joined only with a folder that is alone in it", () => {
  const rows = (...paths: string[]) => outline(treeRows(paths, none));
  expect(rows("a/b/c/x", "a/b/c/y")).toEqual(["a/b/c"]);
  expect(rows("a/b/c/x", "a/b/y")).toEqual(["a/b"]);
  expect(rows("a/b/x", "a/bc/x")).toEqual(["a"]);
  expect(rows("a/b/x", "a/y")).toEqual(["a"]);
});

test("a folder opened while joined stays open when it is split", () => {
  const joined = treeRows(["a/b/x"], none)[0] as Row;
  const open = toggled(none, joined);
  expect(outline(treeRows(["a/b/x", "a/y"], open))).toEqual([
    "a",
    "  b",
    "    x",
    "  y",
  ]);
  const shown = treeRows(["a/b/x"], open)[0] as Row;
  expect(treeRows(["a/b/x", "a/y"], toggled(open, shown))).toHaveLength(1);
});

test("an open tree holds every file once, and names each by its path", async () => {
  const name = fc.stringMatching(/^[a-c.-]{1,2}$/);
  const path = fc
    .array(name, { minLength: 1, maxLength: 4 })
    .map((names) => names.join("/"));
  const listed = fc
    .uniqueArray(path, { maxLength: 30 })
    .map((found) =>
      found
        .filter((each) => !found.some((other) => other.startsWith(`${each}/`)))
        .sort(),
    );
  await fc.assert(
    fc.property(listed, (paths) => {
      const rows = treeRows(paths, all);
      const files = rows.filter(({ kind }) => kind === "file");
      expect(files.map(({ path }) => path).sort()).toEqual(paths);
      const above: string[] = [];
      for (const { level, name, path } of rows) {
        above.length = level - 1;
        above.push(name);
        expect(above.join("/")).toBe(path);
      }
    }),
  );
});

test("the row of a path is its own, or the folder around it", () => {
  const rows = treeRows(["docs/a.md", "src/app/main.py", "src/n.py"], all);
  const found = (path: string | undefined) => rows[rowOf(rows, path)]?.path;
  expect(found("src/n.py")).toBe("src/n.py");
  expect(found("src/app/gone.py")).toBe("src/app");
  expect(found("src/gone.py")).toBe("src");
  expect(found("srcs.py")).toBe("docs");
  expect(found(undefined)).toBe("docs");
  expect(rowOf([], "gone.py")).toBe(0);
});

test("a joined folder is found by any of the folders it joins", () => {
  const rows = treeRows(["a.py/x", "b/c/d/x"], none);
  expect(rowOf(rows, "b")).toBe(1);
  expect(rowOf(rows, "b/c")).toBe(1);
  expect(rowOf(rows, "b/c/d/gone")).toBe(1);
});

test("keys move through the rows", () => {
  const rows = treeRows(paths, new Set(["src/shared"]));
  const after = (from: number, key: string) => rowAfterKey(rows, from, key);
  expect(after(0, "ArrowDown")).toBe(1);
  expect(after(5, "ArrowDown")).toBe(5);
  expect(after(1, "ArrowUp")).toBe(0);
  expect(after(0, "ArrowUp")).toBe(0);
  expect(after(3, "Home")).toBe(0);
  expect(after(0, "End")).toBe(5);
  expect(after(0, "ArrowRight")).toBe(1);
  expect(after(3, "ArrowRight")).toBe(3);
  expect(after(1, "ArrowRight")).toBe(1);
  expect(after(2, "ArrowLeft")).toBe(0);
  expect(after(3, "ArrowLeft")).toBe(3);
  expect(after(0, "F5")).toBeUndefined();
});

test("a letter moves to the next row that starts with it", () => {
  const rows = treeRows(["Alpha", "beta", "axis", "ünit"], none);
  expect(rowAfterKey(rows, 0, "a")).toBe(2);
  expect(rowAfterKey(rows, 2, "A")).toBe(0);
  expect(rowAfterKey(rows, 0, "ü")).toBe(3);
  expect(rowAfterKey(rows, 1, "b")).toBe(1);
  expect(rowAfterKey(rows, 1, "z")).toBeUndefined();
});

test("a section isn't joined with the one folder in it", () => {
  const paths = ["A/b/c/x", "B/b/c/x", "C/A/x"];
  expect(treeRows(paths, none, ["A", "C"]).map(({ name }) => name)).toEqual([
    "A",
    "B/b/c",
    "C",
  ]);
  const open = new Set(["A", "C"]);
  expect(treeRows(paths, open, ["A", "C"]).map(({ name }) => name)).toEqual([
    "A",
    "b/c",
    "B/b/c",
    "C",
    "A",
  ]);
});

test("a typed letter finds a row by the text shown for its name", () => {
  const rows = treeRows(["a", "\udce9"], none);
  expect(rowAfterKey(rows, 0, "\\")).toBe(1);
});

test("F22 lists every name", { timeout: REAL_SYSTEM_MS }, async () => {
  const { folder, put, opened } = await makeWork();
  git(folder, ["init", "-q"]);
  await put("a.py", "bad-\\xE9.py");
  const raw = Buffer.from("bad-\xe9.py", "latin1");
  const isHeld = await trackAndWrite(folder, raw, "its text\n");
  const { ask, workspace, repository, sent } = await opened(folder);
  const listed = await ask("files.list", { repository });
  expect(listed).toEqual({
    ok: true,
    value: ["a.py", "bad-\\xE9.py", "bad-\udce9.py"],
  });
  const { value: paths } = listed as { value: string[] };
  const shown = ["a.py", "bad-\\\\xE9.py", "bad-\\xE9.py"];
  expect(paths.map(shownName)).toEqual(shown);

  const search = "6f0f2f0e-55a5-4c0e-9a55-0f7e35a1c001";
  await ask("names.search", {
    search,
    workspace,
    query: "\\xe9",
    what: "files",
  });
  await vi.waitFor(() => {
    const found = sent.findLast(({ event }) => event === "names.found");
    expect(found?.payload).toMatchObject({
      waiting: [],
      results: [
        { place: { path: "bad-\udce9.py" } },
        { place: { path: "bad-\\xE9.py" } },
      ],
    });
  }, SYSTEM_WAIT);

  const path = "bad-\udce9.py";
  expect(await ask("files.read", { repository, path })).toEqual(
    isHeld
      ? {
          ok: true,
          value: { kind: "text", text: "its text\n", highlight: true },
        }
      : {
          ok: false,
          error: {
            category: "unavailable",
            message:
              "bad-\\xE9.py isn't on the disk, which can't hold a name that isn't UTF-8. To read it here, rename it in Git on a system that can hold it, such as Linux.",
          },
        },
  );
});
