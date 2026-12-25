import {
  mkdir,
  readFile,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import * as fc from "fast-check";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { problemsOf } from "../desktop/builds/diagnostics.ts";
import { Failure } from "../desktop/failure.ts";
import { type Fixture, makeFixture } from "./support/fixture.ts";
import { REAL_SYSTEM_MS } from "./support/limits.ts";
import { assertOnDisk } from "./support/on-disk.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

let fixture: Fixture;
let folder: string;

beforeEach(async () => {
  fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
  folder = fixture.shared;
  await mkdir(join(folder, ".mental"));
  await writeAnchors([]);
});

const anchorsPath = () => join(folder, ".mental/anchors.jsonl");
const printed = (...lines: unknown[]) =>
  lines.map((line) => `${JSON.stringify(line)}\n`).join("");
const writeAnchors = (anchors: unknown[]) =>
  writeFile(anchorsPath(), printed(...anchors));

const problem = { code: "move-race", message: "Two writes race." };
const placed = (path: string, lines = [3, 5]) => ({
  ...problem,
  at: { path, lines },
});

async function placeOf(diagnostic: unknown) {
  const { problems, whyUnplaced } = await problemsOf(
    printed(diagnostic),
    folder,
  );
  expect(problems).toHaveLength(1);
  return { place: problems[0]?.place, whyUnplaced };
}

test("a diagnostic's own place is used before its record's anchor", async () => {
  await writeAnchors([{ id: "a", path: "pyproject.toml", lines: [9, 9] }]);
  // The anchors are read only if a diagnostic has no place of its own.
  const { problems, whyUnplaced } = await problemsOf(
    printed(
      { ...placed("src/shared/client.py"), id: "a" },
      { ...problem, id: "a" },
    ),
    folder,
  );
  expect(problems.map(({ place }) => place)).toEqual([
    { path: "src/shared/client.py", line: 2, column: 0 },
    { path: "pyproject.toml", line: 8, column: 0 },
  ]);
  expect(whyUnplaced).toBeNull();
});

test("a record without an anchor, or no record, gives no place", async () => {
  const none = { place: null, whyUnplaced: null };
  expect(await placeOf({ ...problem, id: "b" })).toEqual(none);
  expect(await placeOf(problem)).toEqual(none);
});

test("a record's first anchor counts", async () => {
  await writeAnchors([
    { id: "a", path: "one.py", lines: [1, 1] },
    { id: "a", path: "two.py", lines: [1, 1] },
  ]);
  const { place } = await placeOf({ ...problem, id: "a" });
  expect(place?.path).toBe("one.py");
});

test("a file that is gone, and a line past the end, keep their place", async () => {
  expect((await placeOf(placed("gone.py", [90, 91]))).place).toEqual({
    path: "gone.py",
    line: 89,
    column: 0,
  });
});

test("a path is the one the file tree shows", async () => {
  const at = async (path: string) => (await placeOf(placed(path))).place?.path;
  expect(await at("./src/../pyproject.toml")).toBe("pyproject.toml");
  expect(await at(join(folder, "pyproject.toml"))).toBe("pyproject.toml");
  await writeFile(join(folder, "cafe\u0301.py"), "");
  expect(await at("cafe\u0301.py")).toBe("cafe\u0301.py".normalize("NFC"));
});

describe("no place outside the repository", () => {
  test.each([
    ["absolute", "/etc/hosts"],
    ["with ..", "../svc-live/pyproject.toml"],
    ["back through itself", "src/../../svc-live/pyproject.toml"],
    ["through a link", "out/pyproject.toml"],
    ["at a link", "linked.toml"],
    ["at a link to nothing", "dangling"],
    ["in a loop of links", "loop/x"],
    ["the repository itself", "."],
    ["an empty path", ""],
    ["a zero character", "a\0b"],
  ])("%s", async (_, path) => {
    await symlink(fixture.svcLive, join(folder, "out"));
    await symlink(
      join(fixture.svcLive, "pyproject.toml"),
      join(folder, "linked.toml"),
    );
    await symlink("nowhere", join(folder, "dangling"));
    await symlink("loop", join(folder, "loop"));
    await writeAnchors([{ id: "a", path: "pyproject.toml", lines: [1, 1] }]);
    const { place } = await placeOf({ ...placed(path), id: "a" });
    expect(place).toBeNull();
  });

  test("whatever the path is made of", async () => {
    await symlink(fixture.svcLive, join(folder, "out"));
    const part = fc.oneof(
      fc.constantFrom("..", ".", "", "out", "src", "shared", "pyproject.toml"),
      fc.string({ unit: "grapheme", maxLength: 5 }),
    );
    await assertOnDisk(
      fc.asyncProperty(
        fc.array(part, { maxLength: 6 }),
        fc.boolean(),
        async (parts, isAbsolute) => {
          const path = `${isAbsolute ? `${folder}/` : ""}${parts.join("/")}`;
          const { place } = await placeOf(placed(path));
          if (!place) return;
          expect(place.path).not.toMatch(/^\/|^$/);
          expect(place.path.split("/")).not.toContain("..");
          expect(place.path.split("/")[0]).not.toBe("out");
        },
      ),
    );
  });
});

/** The list still shows, with the places that need no anchor. */
async function whyUnplaced(): Promise<string | null> {
  const found = await problemsOf(
    printed({ ...problem, id: "a" }, placed("pyproject.toml")),
    folder,
  );
  expect(found.problems.map(({ place }) => place?.path)).toEqual([
    undefined,
    "pyproject.toml",
  ]);
  return found.whyUnplaced;
}

describe("anchors that can't be read leave the list, and say so", () => {
  test("missing", async () => {
    folder = fixture.svcLive;
    expect(await whyUnplaced()).toBe(
      `The places of some problems aren't known: ${anchorsPath()} is missing. Build the model again.`,
    );
  });

  test("a folder", async () => {
    folder = fixture.svcLive;
    await mkdir(anchorsPath(), { recursive: true });
    expect(await whyUnplaced()).toContain(
      "isn't a file. Build the model again.",
    );
  });

  test("unreadable", async () => {
    folder = fixture.svcLive;
    await mkdir(join(folder, ".mental"));
    await symlink("anchors.jsonl", anchorsPath());
    expect(await whyUnplaced()).toContain(
      `${anchorsPath()} can't be read: Error: EL`,
    );
  });

  test("a file above the limit of 50 MB", async () => {
    await truncate(anchorsPath(), 50_000_001);
    expect(await whyUnplaced()).toContain("is larger than 50 MB");
  });
});

describe("anchors that can be read in part", () => {
  test("a file of the most bytes is read, and no larger one", async () => {
    await writeAnchors([{ id: "a", path: "pyproject.toml", lines: [1, 1] }]);
    const text = await readFile(anchorsPath(), "utf8");
    const read = async (largest: number) =>
      problemsOf(printed({ ...problem, id: "a" }), folder, largest);
    for (const largest of [text.length, text.length + 1]) {
      const { problems, whyUnplaced } = await read(largest);
      expect(problems[0]?.place?.path).toBe("pyproject.toml");
      expect(whyUnplaced).toBeNull();
    }
    const { problems, whyUnplaced } = await read(text.length - 1);
    expect(problems[0]?.place).toBeNull();
    expect(whyUnplaced).toContain("is larger than");
  });

  test("bad lines, whose good neighbors count", async () => {
    await writeFile(
      anchorsPath(),
      `{"id":"b"\nnull\n7\n${printed(
        { id: "a", path: 7, lines: [1, 1] },
        { id: "a", path: "x.py", lines: [0, 1] },
        { id: "a", path: "y.py", lines: [2, 2] },
      )}{"id":"a","pa`,
    );
    expect(await placeOf({ ...problem, id: "a" })).toEqual({
      place: { path: "y.py", line: 1, column: 0 },
      whyUnplaced: null,
    });
    expect((await placeOf({ ...problem, id: "c" })).whyUnplaced).toBe(
      `The places of some problems aren't known: some lines of ${anchorsPath()} can't be read. Build the model again.`,
    );
  });
});

test("anchors aren't read when no problem needs them", async () => {
  folder = fixture.svcLive;
  const { whyUnplaced } = await placeOf(placed("pyproject.toml"));
  expect(whyUnplaced).toBeNull();
});

test("nothing printed is no problem, and a last line needs no line break", async () => {
  expect((await problemsOf("", folder)).problems).toEqual([]);
  const text = printed(problem, problem).trimEnd();
  expect((await problemsOf(text, folder)).problems).toHaveLength(2);
});

test("what mentalc adds to a diagnostic later doesn't disturb", async () => {
  const later = { ...problem, severity: "high" };
  expect((await problemsOf(printed(later), folder)).problems).toEqual([
    { ...problem, place: null },
  ]);
});

test("a message is cut only above 10,000 characters", async () => {
  const read = async (length: number) => {
    const message = "m".repeat(length);
    const found = await problemsOf(printed({ ...problem, message }), folder);
    return found.problems[0]?.message;
  };
  expect(await read(9_999)).toHaveLength(9_999);
  expect(await read(10_000)).toBe("m".repeat(10_000));
  expect(await read(10_001)).toBe(`${"m".repeat(10_000)}…`);
});

test.each([
  ["half a line", '{"code":"move-race","mess'],
  ["text", "Compiling the model"],
  ["an empty line", ""],
  ["no diagnostic", '{"code":7}'],
  [
    "a line before the first",
    '{"code":"a","message":"b","at":{"path":"c","lines":[0,1]}}',
  ],
])("%s fails and is named", async (_, line) => {
  const read = problemsOf(`${printed(problem)}${line}\n`, folder);
  await expect(read).rejects.toThrow(Failure);
  await expect(read).rejects.toThrow("line 2 of what it printed");
});

test("a long bad line is quoted in part", async () => {
  const error = await problemsOf("x".repeat(5_000), folder).catch((e) => e);
  expect(error.message.length).toBeLessThan(500);
});

test("any output gives its problems, or an error that names the line", async () => {
  const good = fc.record({
    code: fc.string(),
    message: fc.string({ maxLength: 50 }),
  });
  const line = fc.oneof(
    { weight: 4, arbitrary: good.map((each) => JSON.stringify(each)) },
    fc.json().map((text) => text.replaceAll("\n", " ")),
    fc.string({ unit: "binary" }).map((text) => text.replaceAll("\n", " ")),
  );
  const isGood = (text: string) => {
    try {
      const { code, message } = JSON.parse(text);
      return typeof code === "string" && typeof message === "string";
    } catch {
      return false;
    }
  };
  await fc.assert(
    fc.asyncProperty(fc.array(line, { maxLength: 8 }), async (lines) => {
      const text = lines.map((each) => `${each}\n`).join("");
      const bad = lines.findIndex((each) => !isGood(each));
      const read = problemsOf(text, folder);
      if (bad >= 0) {
        await expect(read).rejects.toThrow(
          `line ${bad + 1} of what it printed`,
        );
        return;
      }
      const { problems } = await read;
      expect(problems.map(({ code, message }) => ({ code, message }))).toEqual(
        lines.map((each) => {
          const { code, message } = JSON.parse(each);
          return { code, message };
        }),
      );
    }),
  );
});
