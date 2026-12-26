import { randomUUID } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import {
  setImmediate as nextTurn,
  setTimeout as pause,
} from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { listFiles } from "../desktop/files/tree.ts";
import { DISK_MS } from "../desktop/navigation/asked.ts";
import { FileNames } from "../desktop/navigation/file-names.ts";
import { NameSearches } from "../desktop/navigation/name-searches.ts";
import { MOST_SYMBOLS } from "../desktop/servers/launch.ts";
import { MOST_NAMES } from "../host/contract.ts";
import { heardNames, inShort } from "./support/heard-names.ts";
import { REAL_SYSTEM_MS, SYSTEM_WAIT } from "./support/limits.ts";
import { linkFolders } from "./support/linked-folders.ts";
import type { ServerPlan } from "./support/servers.ts";
import { standInPool } from "./support/stand-in-pool.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

vi.mock("../desktop/files/tree.ts", { spy: true });

const FIND = "workspace/symbol";
const SYMBOLS = "textDocument/documentSymbol";
const CANCEL = "$/cancelRequest";

let root: string;

beforeEach(async () => {
  vi.mocked(listFiles).mockReset();
  root = await realpath(await mkdtemp(join(tmpdir(), "mental-names-")));
  onTestFinished(() => rm(root, { recursive: true }));
});

async function write(...paths: string[]): Promise<void> {
  for (const path of paths) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), "");
  }
}

interface Options {
  plans?: Record<string, ServerPlan>;
  limits?: ConstructorParameters<typeof NameSearches>[3];
  mostRunning?: number;
  isFollowed?: boolean;
  trusted?: string[];
  diskMs?: number;
}

/** Searches in these folders, linked in one workspace in this order. */
async function openSearch(
  folders: string[],
  {
    plans = {},
    limits = {},
    mostRunning = 8,
    isFollowed = true,
    trusted = [],
    diskMs = DISK_MS,
  }: Options = {},
) {
  const { store, workspace, nameOf, idOf } = await linkFolders(
    root,
    folders.map((folder) => join(root, folder)),
  );
  for (const folder of trusted) {
    await store.trust(idOf(basename(folder)), join(root, folder));
  }
  const { pool, caches, ...servers } = await standInPool(root, plans, {
    mostRunning: { python: mostRunning, rust: mostRunning },
  });
  const heard = heardNames();
  const files = new FileNames(() => isFollowed);
  const searches = new NameSearches(
    { store, servers: pool, caches, diskMs },
    files,
    heard.hear,
    limits,
  );
  onTestFinished(() => searches.stop());

  const begin = async (what: "files" | "symbols", query: string) => {
    const search = randomUUID();
    await searches.search({ search, workspace, what, query });
    return search;
  };
  const shown = (told: Awaited<ReturnType<typeof heard.ended>>) => ({
    results: told.results.map((each) => inShort(each, nameOf)),
    more: told.more,
    problems: told.problems.map(({ repository, message, asksTrust }) => ({
      name: nameOf(repository),
      message,
      asksTrust,
    })),
  });
  return {
    ...servers,
    searches,
    store,
    pool,
    heard,
    files,
    idOf,
    begin,
    shown,
    waitingAt: (search: string) =>
      heard.of(search).map(({ waiting }) => waiting.map(nameOf)),
    find: async (what: "files" | "symbols", query: string) =>
      shown(await heard.ended(await begin(what, query))),
  };
}

test("a search for files finds what the tree shows, of every repository", async () => {
  await write("one/src/client.py", "one/.venv/lib/client.py", "two/client.rs");
  const { find } = await openSearch(["one", "two"]);
  expect(await find("files", "client")).toEqual({
    results: ["two client.rs", "one src/client.py"],
    more: 0,
    problems: [],
  });
});

test("a search for files gives a file in overlapping folders once, under the closest", async () => {
  const decomposed = "all/cafe\u0301";
  await write("all/client.py", "all/in/client.py", "all/inside/client.py");
  await write(`${decomposed}/client.py`);
  const { find } = await openSearch(["all", "all/in", decomposed]);
  const { results } = await find("files", "client");
  expect(results.toSorted()).toEqual([
    "all client.py",
    "all inside/client.py",
    "cafe\u0301 client.py",
    "in client.py",
  ]);
});

test("a search for files names a folder that is gone and one that can't be listed", async () => {
  await write("one/client.py", "two/client.py", "bad/client.py");
  const { find } = await openSearch(["one", "two", "bad"]);
  await rename(join(root, "two"), join(root, "moved"));
  vi.mocked(listFiles).mockImplementation(async ({ path }) => {
    if (path === join(root, "bad")) throw new Error("no list");
    return ["client.py"];
  });
  expect(await find("files", "client")).toEqual({
    results: ["one client.py"],
    more: 0,
    problems: [
      {
        name: "two",
        message: expect.stringContaining("can't be found. Put it back"),
        asksTrust: false,
      },
      {
        name: "bad",
        message: expect.stringContaining("The search failed: Error: no list"),
        asksTrust: false,
      },
    ],
  });
});

test.each([
  [MOST_NAMES - 1, 0],
  [MOST_NAMES, 0],
  [MOST_NAMES + 1, 1],
])(
  "a search for files gives the best of %i and counts the rest: %i",
  async (count, more) => {
    const files = Array.from({ length: count }, (_, at) => `f${1_000 + at}`);
    await write(
      ...files.map((name, at) => `${at % 2 ? "one" : "two"}/${name}`),
    );
    const { find } = await openSearch(["one", "two"]);
    const found = await find("files", "F");
    expect(found.more).toBe(more);
    expect(found.results.map((each) => each.split(" ")[1])).toEqual(
      files.slice(0, MOST_NAMES),
    );
  },
);

test("a search for files lists a followed repository once, until it changes", async () => {
  await write("one/a.py");
  const { find, files, idOf } = await openSearch(["one"]);
  await find("files", "a");
  await write("one/ab.py");
  expect((await find("files", "a")).results).toEqual(["one a.py"]);
  expect(listFiles).toHaveBeenCalledOnce();
  files.forget(idOf("one"));
  expect(await find("files", "a")).toMatchObject({
    results: ["one a.py", "one ab.py"],
  });
});

test("a search for files lists one that isn't followed, or that failed, each time", async () => {
  await write("one/a.py");
  const { find } = await openSearch(["one"], { isFollowed: false });
  await find("files", "a");
  await write("one/ab.py");
  expect((await find("files", "a")).results).toHaveLength(2);
  const followed = new FileNames(() => true);
  const one = { path: join(root, "one"), id: "1" } as Parameters<
    FileNames["of"]
  >[0];
  vi.mocked(listFiles).mockRejectedValueOnce(new Error("no list"));
  await expect(followed.of(one)).rejects.toThrow("no list");
  expect(await followed.of(one)).toHaveLength(2);
});

/** Lists a folder twice: the first list ends when the test says so. */
async function listTwice(names: FileNames, id: string) {
  await write("one/a.py");
  const one = { path: join(root, "one"), id } as Parameters<FileNames["of"]>[0];
  const first = Promise.withResolvers<string[]>();
  vi.mocked(listFiles).mockReturnValueOnce(first.promise);
  const before = names.of(one);
  names.forget(id);
  return { first, before, after: names.of(one), ask: () => names.of(one) };
}

test("a search for files keeps no list that was begun before a change", async () => {
  const names = new FileNames((id) => id === "followed");
  for (const id of ["followed", "other"]) {
    const { first, before, after, ask } = await listTwice(names, id);
    expect(ask()).toBe(after);
    first.resolve(["old"]);
    expect(await before).toEqual(["old"]);
    expect(await after).toEqual(["a.py"]);
  }
});

test("a list that fails late leaves the newer one", async () => {
  const names = new FileNames(() => true);
  const { first, before, after, ask } = await listTwice(names, "1");
  first.reject(new Error("too late"));
  await expect(before).rejects.toThrow("too late");
  expect(ask()).toBe(after);
});

const slowDisk = (limit: string) =>
  `Reading the disk took longer than ${limit}. A network volume or a disk may not answer: connect it again or eject it, then try again.`;

test("a search for files names a folder whose disk doesn't answer, and the next one lists it anew", async () => {
  await write("one/client.py", "two/client.py");
  const { find } = await openSearch(["one", "two"], { diskMs: 300 });
  vi.mocked(listFiles)
    .mockResolvedValue(["client.py"])
    .mockReturnValueOnce(new Promise(() => {}));
  expect(await find("files", "client")).toEqual({
    results: ["two client.py"],
    more: 0,
    problems: [{ name: "one", message: slowDisk("0.3 s"), asksTrust: false }],
  });
  const { results, problems } = await find("files", "client");
  expect(results.toSorted()).toEqual(["one client.py", "two client.py"]);
  expect(problems).toEqual([]);
});

test("a search for files keeps a slow list that an earlier query began", async () => {
  await write("one/client.py");
  const { begin, heard, shown } = await openSearch(["one"], { diskMs: 600 });
  const listed = Promise.withResolvers<string[]>();
  vi.mocked(listFiles).mockReturnValueOnce(listed.promise);
  await begin("files", "c");
  await pause(400);
  const next = await begin("files", "cl");
  await pause(300);
  listed.resolve(["client.py"]);
  expect(shown(await heard.ended(next))).toMatchObject({
    results: ["one client.py"],
    problems: [],
  });
  await heard.ended(await begin("files", "cli"));
  expect(listFiles).toHaveBeenCalledOnce();
});

test("a search whose workspace's disk doesn't answer says so", async () => {
  const { store, begin } = await openSearch([], { diskMs: 300 });
  vi.spyOn(store, "repositoriesOf").mockReturnValue(new Promise(() => {}));
  await expect(begin("files", "client")).rejects.toThrow(slowDisk("0.3 s"));
});

const at = (line: number, character: number) => ({ line, character });
const over = (line: number, from: number, to: number) => ({
  start: at(line, from),
  end: at(line, to),
});

/** As a server gives it: at its whole declaration, on one line. */
const given = (name: string, path: string, line = 0, more: object = {}) => ({
  name,
  kind: 5,
  location: {
    uri: pathToFileURL(join(root, path)).href,
    range: over(line, 0, 40),
  },
  ...more,
});

const finding = (found: unknown, more: ServerPlan = {}): ServerPlan => ({
  ...more,
  answers: { [FIND]: found, [SYMBOLS]: [], ...more.answers },
});

test("a search for symbols gives where the name is declared, and in what", async () => {
  await write("one/pyproject.toml", "one/a.py");
  const method = {
    kind: 6,
    range: over(1, 4, 40),
    selectionRange: over(1, 8, 13),
  };
  const type = {
    name: "fetch",
    kind: 5,
    range: { start: at(0, 0), end: at(1, 40) },
    selectionRange: over(0, 6, 11),
    children: [
      { ...method, name: "other" },
      { ...method, name: "fetch" },
    ],
  };
  const inMethod = given("fetch", "one/a.py", 1, { kind: 6 });
  inMethod.location.range = over(1, 4, 40);
  const { find } = await openSearch(["one"], {
    plans: {
      one: finding(
        [
          given("fetch", "one/a.py"),
          inMethod,
          given("fetched", "one/a.py", 7, { kind: 99, containerName: "Box" }),
        ],
        {
          answers: {
            [SYMBOLS]: [
              { ...type, name: "Before", range: over(5, 0, 1) },
              type,
            ],
          },
        },
      ),
    },
  });
  expect(await find("symbols", "fetch")).toEqual({
    results: [
      "class fetch one a.py:0:6",
      "method fetch.fetch one a.py:1:8",
      "symbol Box.fetched one a.py:7:0",
    ],
    more: 0,
    problems: [],
  });
});

test("a search for symbols leaves out what is in a library, elsewhere, gone or no file", async () => {
  await write(
    "one/pyproject.toml",
    "one/real.py",
    "one/lib/python3.13/site-packages/a.py",
    "elsewhere.py",
  );
  await symlink(join(root, "one/real.py"), join(root, "one/link.py"));
  await symlink(join(root, "elsewhere.py"), join(root, "one/out.py"));
  const noFile = given("A", "one/real.py");
  noFile.location.uri = "untitled:one";
  const { find, received } = await openSearch(["one"], {
    plans: {
      one: finding([
        noFile,
        given("A", "one/lib/python3.13/site-packages/a.py"),
        given("A", "elsewhere.py"),
        given("A", "one/gone.py"),
        given("A", "one/out.py"),
        given("A", "one/link.py"),
        given("A", "one/real.py"),
        given("A", "one/real.py", 3),
      ]),
    },
  });
  expect(await find("symbols", " a#* \n")).toEqual({
    results: ["class A one real.py:0:0", "class A one real.py:3:0"],
    more: 0,
    problems: [],
  });
  const asked = await received("one");
  const paramsOf = (wanted: string) =>
    asked.filter(({ method }) => method === wanted).map(({ params }) => params);
  expect(paramsOf(FIND)).toEqual([{ query: "a" }]);
  const { uri } = given("A", "one/real.py").location;
  const symbolsOfReal = asked.filter(
    ({ method, params }) =>
      method === SYMBOLS && JSON.stringify(params).includes(uri),
  );
  expect(symbolsOfReal).toHaveLength(1);
});

test.each<[string, number, boolean]>([
  [".rs", MOST_SYMBOLS - 1, false],
  [".rs", MOST_SYMBOLS, true],
  [".rs", MOST_SYMBOLS + 1, true],
  ["", MOST_SYMBOLS, false],
])(
  "a search for symbols of which one%s gives %i can lack some: %s",
  async (ending, count, isCut) => {
    const manifest = ending === "" ? "pyproject.toml" : "Cargo.toml";
    await write(`one/${manifest}`, "one/a", `two/${manifest}`);
    const found = Array.from({ length: count }, (_, line) =>
      given("A", "one/a", line),
    );
    const { begin, heard } = await openSearch(["one", "two"], {
      plans: {
        [`one${ending}`]: finding(found),
        [`two${ending}`]: finding([]),
      },
      trusted: ["one", "two"],
      // The second answers after the first.
      mostRunning: 1,
      limits: { pauseMs: 0 },
    });
    const told = await heard.ended(await begin("symbols", "A"));
    expect(told).toMatchObject({ more: count - MOST_NAMES, isCut });
  },
);

test("a search for symbols gives one in overlapping folders once, under the closest", async () => {
  await write("all/pyproject.toml", "all/in/pyproject.toml", "all/in/a.py");
  await write("all/docs/a.py");
  const found = [given("A", "all/in/a.py"), given("A", "all/docs/a.py")];
  const { find } = await openSearch(["all", "all/in", "all/docs"], {
    plans: { all: finding(found), in: finding(found) },
  });
  expect((await find("symbols", "A")).results.sort()).toEqual([
    "class A docs a.py:0:0",
    "class A in a.py:0:0",
  ]);
});

test("a search for symbols shows a file that can't be reached at the path its server gives", async () => {
  await write("one/pyproject.toml", "one/shut/a.py");
  const shut = join(root, "one/shut");
  await chmod(shut, 0);
  onTestFinished(() => chmod(shut, 0o755));
  const { find } = await openSearch(["one"], {
    plans: { one: finding([given("A", "one/shut/a.py")]) },
  });
  expect((await find("symbols", "A")).results).toEqual([
    "class A one shut/a.py:0:0",
  ]);
});

test.each([
  [MOST_NAMES - 1, 0],
  [MOST_NAMES, 0],
  [MOST_NAMES + 1, 1],
])(
  "a search for symbols gives the best of %i and counts the rest: %i",
  async (count, more) => {
    await write("one/pyproject.toml", "one/a.py");
    const found = Array.from({ length: count }, (_, line) =>
      given("A", "one/a.py", line),
    );
    const { find } = await openSearch(["one"], {
      plans: {
        one: finding([
          given("A", "one/0.py"),
          given("Abroad", "elsewhere.py"),
          ...found.toReversed(),
        ]),
      },
    });
    const { results, ...rest } = await find("symbols", "a");
    expect(rest).toEqual({ more, problems: [] });
    expect(results).toEqual(
      found.slice(0, MOST_NAMES).map((_, line) => `class A one a.py:${line}:0`),
    );
  },
);

test("a search for symbols tells the results as they come, always in the same order", async () => {
  await write(
    "one/pyproject.toml",
    "one/a.py",
    "two/pyproject.toml",
    "two/b.py",
  );
  for (const late of ["one", "two"]) {
    const lateUntil = join(root, "servers/go");
    const slow = (name: string): ServerPlan =>
      name === late ? { answersLate: FIND, lateUntil } : {};
    const app = await openSearch(["one", "two"], {
      plans: {
        one: finding([given("A", "one/a.py")], slow("one")),
        two: finding([given("A", "two/b.py")], slow("two")),
      },
    });
    const search = await app.begin("symbols", "A");
    await vi.waitFor(
      () => expect(app.heard.of(search)).toHaveLength(2),
      SYSTEM_WAIT,
    );
    await writeFile(lateUntil, "");
    const last = app.shown(await app.heard.ended(search));
    expect(last.results).toEqual([
      "class A one a.py:0:0",
      "class A two b.py:0:0",
    ]);
    expect(app.waitingAt(search)).toEqual([["one", "two"], [late], []]);
    expect(app.heard.of(search)[1]?.results).toHaveLength(1);
    app.searches.stop();
    await app.pool.stopAll();
    await rm(join(root, "data"), { recursive: true });
    await rm(join(root, "servers"), { recursive: true });
  }
});

test("a search for symbols asks both servers of a repository with both languages", async () => {
  await write("one/pyproject.toml", "one/Cargo.toml", "one/a.py", "one/b.rs");
  const app = await openSearch(["one"], {
    trusted: ["one"],
    plans: {
      one: finding([given("A", "one/a.py")]),
      "one.rs": finding([given("A", "one/b.rs", 0, { kind: 23 })]),
    },
  });
  const search = await app.begin("symbols", "A");
  expect(app.shown(await app.heard.ended(search)).results).toEqual([
    "class A one a.py:0:0",
    "struct A one b.rs:0:0",
  ]);
  expect(app.waitingAt(search)).toEqual([["one"], ["one"], []]);
});

test("a search for symbols names one that isn't trusted, one that is gone and one that fails", async () => {
  await write("both/pyproject.toml", "both/Cargo.toml", "both/a.py");
  await write("gone/pyproject.toml", "bad/pyproject.toml");
  const app = await openSearch(["both", "gone", "bad"], {
    plans: {
      both: finding([given("A", "both/a.py")]),
      bad: { errors: { [FIND]: "No index" } },
    },
  });
  await rename(join(root, "gone"), join(root, "moved"));
  expect(await app.find("symbols", "A")).toEqual({
    results: ["class A both a.py:0:0"],
    more: 0,
    problems: [
      {
        name: "both",
        message: expect.stringContaining("trust"),
        asksTrust: true,
      },
      {
        name: "gone",
        message: expect.stringContaining("can't be found"),
        asksTrust: false,
      },
      {
        name: "bad",
        message: expect.stringContaining("No index"),
        asksTrust: false,
      },
    ],
  });
});

test("a search for symbols names one that is slow, and has it stop", async () => {
  await write("one/pyproject.toml");
  const { find, got } = await openSearch(["one"], {
    plans: { one: { neverAnswers: FIND } },
    limits: { answerMs: 200 },
  });
  expect((await find("symbols", "A")).problems).toEqual([
    {
      name: "one",
      message:
        "The language server didn't find the symbols within 0.2 s. Search again: it can answer faster once it knows more.",
      asksTrust: false,
    },
  ]);
  await got("one", CANCEL);
});

test("a search for symbols asks nothing for no letters", async () => {
  await write("one/pyproject.toml");
  const { find, starts } = await openSearch(["one"], { plans: { one: {} } });
  expect(await find("symbols", " #*")).toEqual({
    results: [],
    more: 0,
    problems: [],
  });
  expect(await starts("one")).toEqual([]);
});

describe("a search by name that is over", () => {
  type App = Awaited<ReturnType<typeof openSearch>>;
  const ends: [string, (app: App, search: string) => unknown][] = [
    ["cancelled", (app, search) => app.searches.cancel(search)],
    ["followed by another", (app) => app.begin("files", "a")],
  ];

  test.each(ends)(
    "since it was %s ends at its server too, and tells nothing",
    async (_, end) => {
      await write("one/pyproject.toml");
      const app = await openSearch(["one"], {
        plans: { one: { neverAnswers: FIND } },
      });
      const search = await app.begin("symbols", "A");
      await app.got("one", FIND);
      app.searches.cancel(randomUUID());
      const told = app.heard.of(search).length;
      await end(app, search);
      await app.got("one", CANCEL);
      expect(app.heard.of(search)).toHaveLength(told);
    },
  );

  test("since it was cancelled isn't told as stopped later", async () => {
    await write("one/a.py");
    vi.mocked(listFiles).mockReturnValueOnce(new Promise(() => {}));
    const app = await openSearch(["one"]);
    const search = await app.begin("files", "a");
    app.searches.cancel(search);
    app.searches.stop();
    expect(app.waitingAt(search)).toEqual([["one"]]);
  });

  test("before it is known where to look asks nobody", async () => {
    await write("one/pyproject.toml");
    const app = await openSearch(["one"], { plans: { one: {} } });
    const begun = app.begin("symbols", "A");
    app.searches.stop();
    await expect(begun).rejects.toThrow("The search was stopped");
    expect(app.heard.told).toEqual([]);
    expect(await app.starts("one")).toEqual([]);
  });

  test("while files are listed tells nothing, and the list is kept", async () => {
    await write("one/a.py");
    const listed = Promise.withResolvers<string[]>();
    vi.mocked(listFiles).mockReturnValueOnce(listed.promise);
    const app = await openSearch(["one"]);
    const first = await app.begin("files", "a");
    const next = app.find("files", "a");
    listed.resolve(["a.py"]);
    expect((await next).results).toEqual(["one a.py"]);
    expect(app.waitingAt(first)).toEqual([["one"]]);
    expect(listFiles).toHaveBeenCalledOnce();
  });
});

describe("a search by name that was stopped", () => {
  test("names what it still waited for, and ends at its server too", async () => {
    await write("one/pyproject.toml", "one/a.py");
    await write("two/pyproject.toml", "two/Cargo.toml");
    const app = await openSearch(["one", "two"], {
      trusted: ["two"],
      plans: {
        one: finding([given("A", "one/a.py")]),
        two: { neverAnswers: FIND },
        "two.rs": { neverAnswers: FIND },
      },
    });
    const search = await app.begin("symbols", "A");
    await app.got("two", FIND);
    await app.heard.until(() => app.waitingAt(search).at(-1)?.length === 1);
    app.searches.stop();
    const told = app.heard.of(search).length;
    expect(app.shown(await app.heard.ended(search))).toEqual({
      results: ["class A one a.py:0:0"],
      more: 0,
      problems: [
        {
          name: "two",
          message:
            "The search was stopped before it was finished: the workspace changed. Search again.",
          asksTrust: false,
        },
      ],
    });
    await app.got("two", CANCEL);
    app.searches.stop();
    expect(app.heard.of(search)).toHaveLength(told);
  });

  test("tells nothing if all have answered", async () => {
    await write("one/a.py");
    const app = await openSearch(["one"]);
    const search = await app.begin("files", "a");
    await app.heard.ended(search);
    app.searches.stop();
    expect(app.waitingAt(search)).toEqual([["one"], []]);
  });

  test("tells nothing of the search before it", async () => {
    await write("one/pyproject.toml");
    const app = await openSearch(["one"], {
      plans: { one: { neverAnswers: FIND } },
    });
    const before = await app.begin("symbols", "A");
    const begun = app.begin("symbols", "Ab");
    app.searches.stop();
    await expect(begun).rejects.toThrow("The search was stopped");
    expect(app.waitingAt(before)).toEqual([["one"]]);
  });
});

test("a search for files that is over lists no more repositories", async () => {
  const folders = ["one", "two", "three", "four", "five"];
  for (const folder of folders) await write(`${folder}/a.py`);
  const listed = Promise.withResolvers<string[]>();
  vi.mocked(listFiles).mockReturnValue(listed.promise);
  const app = await openSearch(folders);
  await app.begin("files", "a");
  await vi.waitFor(
    () => expect(listFiles).toHaveBeenCalledTimes(4),
    SYSTEM_WAIT,
  );
  app.searches.stop();
  listed.resolve(["a.py"]);
  await nextTurn();
  expect(listFiles).toHaveBeenCalledTimes(4);
});

describe("a search in more repositories than servers can run", () => {
  const names = ["one", "two", "three"];
  const open = async (pauseMs: number) => {
    for (const name of names)
      await write(`${name}/pyproject.toml`, `${name}/a.py`);
    const plans = Object.fromEntries(
      names.map((name) => [name, finding([given("A", `${name}/a.py`)])]),
    );
    return openSearch(names, { plans, mostRunning: 2, limits: { pauseMs } });
  };
  const running = async (app: Awaited<ReturnType<typeof open>>) => {
    const starts = await Promise.all(names.map((name) => app.starts(name)));
    return starts.map((each) => each.length);
  };

  test("asks those there is room for, and the rest after a pause", async () => {
    const app = await open(1_000);
    const begun = performance.now();
    const search = await app.begin("symbols", "A");
    expect((await app.heard.ended(search)).results).toHaveLength(3);
    // A timer can be a moment early.
    expect(performance.now() - begun).toBeGreaterThan(990);
    expect(app.waitingAt(search).at(-2)).toEqual(["three"]);
    expect(await running(app)).toEqual([1, 1, 1]);
  });

  test("starts and ends no server at each letter", async () => {
    const app = await open(60_000);
    for (const query of ["A", "Ab", "Abc"]) {
      const search = await app.begin("symbols", query);
      await app.heard.until(() => app.heard.of(search).length === 3);
    }
    app.searches.stop();
    expect(await running(app)).toEqual([1, 1, 0]);
  });
});
