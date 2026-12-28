import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import {
  type FileName,
  rankFiles,
  rankSymbols,
} from "../desktop/navigation/search.ts";

const named = (...paths: string[]): FileName[] =>
  paths.map((path) => ({ repository: "a", path }));
const pathsFor = (query: string, ...paths: string[]) =>
  rankFiles(query, named(...paths)).map(({ path }) => path);

describe("ranks files", () => {
  test("that have the letters in order, ignoring case", () => {
    const paths = ["src/Client.py", "src/tneilc.py", "Clip/enter.txt", "cli"];
    expect(pathsFor("client", ...paths)).toEqual([
      "src/Client.py",
      "Clip/enter.txt",
    ]);
    expect(pathsFor("CLIENT", "src/client.py")).toEqual(["src/client.py"]);
    expect(pathsFor("cc", "c.txt")).toEqual([]);
  });

  test("with the letters in the name before those with them in the folders", () => {
    expect(
      pathsFor("app", "app/x.py", "a/much/longer/path/to/my_app.py", "a/p/p"),
    ).toEqual(["a/much/longer/path/to/my_app.py", "a/p/p", "app/x.py"]);
  });

  test("with the shorter path first, then by path and repository", () => {
    expect(pathsFor("a", "b/a.py", "a.py", "a/a.py")).toEqual([
      "a.py",
      "a/a.py",
      "b/a.py",
    ]);
    const [one, other] = [
      { repository: "1", path: "a.py" },
      { repository: "2", path: "a.py" },
    ];
    expect(rankFiles("a", [other, one])).toEqual([one, other]);
    expect(rankFiles("a", [one, other])).toEqual([one, other]);
  });

  test("by a part of their path, and with spaces in the query or the name", () => {
    const paths = ["src/app/main.py", "app/main.py", "my notes.md"];
    expect(pathsFor("app/main", ...paths)).toEqual([
      "app/main.py",
      "src/app/main.py",
    ]);
    expect(pathsFor(" src  main\n", ...paths)).toEqual(["src/app/main.py"]);
    expect(pathsFor("my notes", ...paths)).toEqual(["my notes.md"]);
  });

  test("in any alphabet, in composed or decomposed letters", () => {
    const paths = ["Größe.py", "ÉTÉ.py", "ΟΔΟΣ.py", "𝒳😀.py", "😁.py"];
    expect(pathsFor("GRÖSSE", ...paths)).toEqual(["Größe.py"]);
    expect(pathsFor("e\u0301te\u0301", ...paths)).toEqual(["ÉTÉ.py"]);
    expect(pathsFor("οδος", ...paths)).toEqual(["ΟΔΟΣ.py"]);
    expect(pathsFor("😀", ...paths)).toEqual(["𝒳😀.py"]);
  });

  test("by the text shown for a name that isn't UTF-8", () => {
    const paths = ["bad-\udce9.py", "bad-\\xE9.py", "bad-e9.py"];
    expect(pathsFor("\\xe9", ...paths)).toEqual(paths.slice(0, 2));
    expect(pathsFor("\\\\xe9", ...paths)).toEqual(["bad-\\xE9.py"]);
  });

  test("all of them for no letters, the shortest path first", () => {
    expect(pathsFor(" ", "src/b.py", "a.py")).toEqual(["a.py", "src/b.py"]);
  });
});

describe("ranks any files", () => {
  const letters = fc.constantFrom(..."aAbB/. é😀");
  const files = fc.array(
    fc.record({
      repository: fc.constantFrom("1", "2"),
      path: fc.string({ unit: letters, minLength: 1, maxLength: 12 }),
    }),
  );
  const query = fc.string({ unit: letters, maxLength: 4 });

  test("in one order, whatever order they are given in", async () => {
    await fc.assert(
      fc.property(
        query,
        files.chain((given) =>
          fc.tuple(
            fc.constant(given),
            fc.shuffledSubarray(given, { minLength: given.length }),
          ),
        ),
        (typed, [given, shuffled]) => {
          const ranked = rankFiles(typed, given);
          expect(rankFiles(typed, shuffled)).toEqual(ranked);
          expect(rankFiles(typed, ranked)).toEqual(ranked);
        },
      ),
    );
  });

  test("and gives exactly those whose letters match", async () => {
    await fc.assert(
      fc.property(query, files, (typed, given) => {
        const pattern = [...typed.toUpperCase()]
          .filter((letter) => letter !== " ")
          .map((letter) => letter.replace(".", "\\."))
          .join(".*");
        const isMatch = ({ path }: FileName) =>
          new RegExp(pattern, "u").test(path.toUpperCase());
        const ranked = rankFiles(typed, given);
        expect(ranked).toHaveLength(given.filter(isMatch).length);
        expect(
          ranked.every((each) => given.includes(each) && isMatch(each)),
        ).toBe(true);
      }),
    );
  });
});

test("ranks symbols by name, file and place, whatever order they are given in", async () => {
  const symbol = (
    name: string,
    path: string,
    line: number,
    column: number,
  ) => ({
    place: { repository: "a", path, line, column },
    symbol: { name, kind: "variable", container: null },
  });
  const ranked = [
    symbol("b", "z.py", 9, 9),
    symbol("ab", "a.py", 1, 8),
    symbol("ab", "a.py", 2, 0),
    symbol("ab", "a.py", 2, 4),
    symbol("ab", "in/a.py", 0, 0),
    symbol("ac", "a.py", 0, 0),
  ];
  const shuffled = fc.shuffledSubarray(ranked, { minLength: ranked.length });
  await fc.assert(
    fc.property(shuffled, (given) => {
      expect(rankSymbols(given)).toEqual(ranked);
    }),
  );
});

test("ranks 100,000 files within 200 ms when each of them matches", () => {
  const many = Array.from({ length: 100_000 }, (_, index) => ({
    repository: "a",
    path: `services/part-${index % 97}/src/module_${(index * 7919) % 100_003}/client.py`,
  }));
  let fastest = Number.POSITIVE_INFINITY;
  // Other programs can slow a run down, and none speeds one up.
  for (let run = 0; run < 7 && fastest >= 200; run += 1) {
    const before = process.cpuUsage();
    expect(rankFiles("client", many)).toHaveLength(many.length);
    const { user, system } = process.cpuUsage(before);
    fastest = Math.min(fastest, (user + system) / 1_000);
  }
  expect(fastest).toBeLessThan(200);
});
