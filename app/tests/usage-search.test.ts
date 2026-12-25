import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import {
  cp,
  mkdir,
  rename,
  rm,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { basename, join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import {
  type SearchLimits,
  UsageSearches,
} from "../desktop/navigation/usage-searches.ts";
import { linksOf } from "../desktop/repository-links.ts";
import { launchTy, stubsIn } from "../desktop/servers/launch.ts";
import { ServerPool } from "../desktop/servers/pool.ts";
import { WorkspaceStore } from "../desktop/workspaces.ts";
import type { Place } from "../host/contract.ts";
import { type Fixture, makeFixture } from "./support/fixture.ts";
import { heardUsages, shortly } from "./support/heard-usages.ts";
import { REAL_SYSTEM_MS } from "./support/limits.ts";
import { type ServerPlan, standInServer } from "./support/servers.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

vi.mock("node:fs/promises", { spy: true });

const DEFINITION = "textDocument/definition";
const REFERENCES = "textDocument/references";
const SYMBOLS = "textDocument/documentSymbol";
const CANCEL = "$/cancelRequest";

let fixture: Fixture;
let client: string;
let copy: string;

beforeEach(async () => {
  fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
  client = join(fixture.shared, "src/shared/client.py");
  copy = join(
    fixture.svcCopy,
    ".venv/lib/python3.13/site-packages/shared/client.py",
  );
});

const location = (path: string, line = 0, character = 6) => ({
  uri: pathToFileURL(path).href,
  range: {
    start: { line, character },
    end: { line, character: character + 6 },
  },
});
const symbol = (name: string, character = 6) => {
  const { range } = location("/", 0, character);
  return { name, kind: 5, range, selectionRange: range };
};

/** Finds the declaration of `Client`, and answers `found` as its usages. */
const finding = (found: unknown, more: ServerPlan = {}): ServerPlan => ({
  ...more,
  answers: {
    [DEFINITION]: location(client),
    [REFERENCES]: found,
    [SYMBOLS]: [symbol("Client")],
    ...more.answers,
  },
});

async function standInServers(plans: Record<string, ServerPlan>) {
  return new Map(
    await Promise.all(
      Object.entries(plans).map(
        async ([name, plan]) =>
          [
            name,
            await standInServer(join(fixture.root, "servers", name), [plan]),
          ] as const,
      ),
    ),
  );
}

function poolOf(
  servers: Awaited<ReturnType<typeof standInServers>>,
  caches: string,
) {
  const serverOf = (name: string) => {
    const server = servers.get(name);
    if (!server) throw new Error(`No server for ${name}.`);
    return server;
  };
  const pool = new ServerPool(
    {
      python: (found, signal) =>
        launchTy(serverOf(basename(found.path)).program, caches, found, signal),
      rust: () => Promise.reject(new Error("No Rust here.")),
    },
    () => {},
  );
  return { serverOf, pool };
}

function askingOf(
  searches: UsageSearches,
  heard: ReturnType<typeof heardUsages>,
  nameOf: (repository: string) => string,
  place: Place,
) {
  async function find(search: string = randomUUID(), at = place) {
    const { searching, problems, omitsUses } = await searches.find({
      search,
      place: at,
    });
    return {
      search,
      omitsUses,
      searching: searching.map(nameOf).sort(),
      problems: problems.map(({ repository, ...why }) => ({
        ...why,
        name: nameOf(repository),
      })),
    };
  }

  /** What was told once every repository has finished. */
  async function whole(at = place) {
    const started = await find(randomUUID(), at);
    const { search, searching, problems, omitsUses } = started;
    await heard.ended(search, searching.length);
    const finished = heard.finishedOf(search);
    return {
      searching,
      problems,
      omitsUses,
      usages: heard.usagesOf(search).map((each) => shortly(each, nameOf)),
      failed: finished.flatMap(({ repository, problem }) =>
        problem ? [`${nameOf(repository)}: ${problem.message}`] : [],
      ),
      omitted: finished.reduce((sum, each) => sum + each.omitted, 0),
    };
  }

  return { find, whole };
}

/** A search from the declaration of `Client`, of servers with these plans. */
async function openSearch(
  plans: Record<string, ServerPlan>,
  {
    folders = Object.keys(plans).map((name) => join(fixture.root, name)),
    diskMs,
    ...limits
  }: SearchLimits & { folders?: string[]; diskMs?: number } = {},
) {
  const { root } = fixture;
  const servers = await standInServers(plans);
  const store = new WorkspaceStore(join(root, "data"));
  const { id: workspace } = await store.create("Tools");
  const names = new Map<string, string>();
  for (const folder of folders) {
    names.set((await store.link(workspace, folder)).id, basename(folder));
  }
  const caches = join(root, "caches");
  const { serverOf, pool } = poolOf(servers, caches);
  const heard = heardUsages();
  const app = {
    store,
    servers: pool,
    caches,
    ...(diskMs === undefined ? {} : { diskMs }),
  };
  const searches = new UsageSearches(app, heard.hear, limits);
  onTestFinished(() => {
    searches.stop();
    pool.stopAll();
  });
  const nameOf = (id: string) => names.get(id) as string;
  const idOf = (name: string) =>
    [...names].find(([, each]) => each === name)?.[0] as string;
  const place = {
    repository: idOf("shared"),
    path: "src/shared/client.py",
    line: 0,
    column: 6,
  };
  /** Settles once a server got a message of this method. */
  const got = (name: string, method: string) =>
    vi.waitFor(
      async () => {
        const received = await serverOf(name).received();
        expect(received.map((each) => each.method)).toContain(method);
      },
      { timeout: 20_000, interval: 20 },
    );

  return {
    ...askingOf(searches, heard, nameOf, place),
    searches,
    store,
    workspace,
    pool,
    heard,
    place,
    idOf,
    got,
    received: (name: string) => serverOf(name).received(),
    starts: (name: string) => serverOf(name).starts(),
  };
}

const inReport = "shared src/shared/report.py:2:9 client = [Client]()";
const inLive = "svc-live main.py:3:9 client = [Client]()";
const inCopy = "svc-copy main.py:2:9 client = [Client]() (matched by name)";

const three = (): Record<string, ServerPlan> => ({
  shared: finding([
    location(client),
    location(join(fixture.shared, "src/shared/report.py"), 2, 9),
  ]),
  "svc-live": finding([location(join(fixture.svcLive, "main.py"), 3, 9)]),
  "svc-copy": finding([
    location(copy),
    location(copy, 7, 24),
    location(join(fixture.svcCopy, "main.py"), 2, 9),
  ]),
});

test("a search gives usages but not the declaration or what is in a library", async () => {
  const { whole } = await openSearch(three());
  const { usages, ...rest } = await whole();
  expect(usages.sort()).toEqual([inReport, inCopy, inLive].sort());
  expect(rest).toEqual({
    searching: ["shared", "svc-copy", "svc-live"],
    problems: [],
    omitsUses: false,
    failed: [],
    omitted: 0,
  });
});

test("a search asks at the copy, where its own name is", async () => {
  const plans = three();
  plans["svc-copy"] = finding([], {
    answers: { [SYMBOLS]: [symbol("Client")] },
  });
  const { whole, received } = await openSearch(plans);
  await whole();
  const [asked] = (await received("svc-copy")).filter(
    ({ method }) => method === REFERENCES,
  );
  expect(asked?.params).toEqual({
    textDocument: { uri: pathToFileURL(copy).href },
    position: { line: 0, character: 6 },
    context: { includeDeclaration: true },
  });
});

test("a search names a repository whose copy hasn't the name", async () => {
  const plans = three();
  plans["svc-copy"] = finding([], {
    answers: { [SYMBOLS]: [symbol("Other")] },
  });
  const { whole } = await openSearch(plans);
  const { usages, failed } = await whole();
  expect(usages.sort()).toEqual([inReport, inLive]);
  expect(failed).toEqual([
    `svc-copy: ${copy} has nothing named Client. Install the current version there, then search again.`,
  ]);
});

test.each<[string, ServerPlan, () => string]>([
  [
    "has no symbol",
    { answers: { [SYMBOLS]: [] } },
    () =>
      `svc-copy: The language server doesn't say what Client in ${client} belongs to, so it can't be found in another copy of that file. Search from a class or a function around it.`,
  ],
  [
    "is of a server that knows no symbols",
    { errors: { [SYMBOLS]: "no symbols" } },
    () => expect.stringMatching(/^svc-copy: .*no symbols/),
  ],
])(
  "a search names a repository whose copy can't be matched to a name that %s",
  async (_, more, message) => {
    const plans = three();
    plans.shared = finding([], more);
    const { usages, failed } = await (await openSearch(plans)).whole();
    expect(usages).toEqual([inLive]);
    expect(failed).toEqual([message()]);
  },
);

test("a search names a repository without an environment, and lists the others", async () => {
  await rm(join(fixture.svcCopy, ".venv"), { recursive: true });
  const { whole, starts } = await openSearch(three());
  const { usages, searching, problems } = await whole();
  expect(usages.sort()).toEqual([inReport, inLive]);
  expect(searching).toEqual(["shared", "svc-live"]);
  expect(problems).toEqual([
    {
      name: "svc-copy",
      message: `There is no Python environment at ${join(fixture.svcCopy, ".venv")}. Run uv sync to make it.`,
      command: "uv sync",
    },
  ]);
  expect(await starts("svc-copy")).toEqual([]);
});

/** A search from `main.py` of what a function in shared's file declares. */
async function searchOfLocal(
  name: string,
  { declaredIn = client, spoil = async () => {} } = {},
) {
  const symbols = [
    {
      ...{ name: "fetch", kind: 12, range: location("/").range },
      selectionRange: location("/", 9).range,
    },
  ];
  const answers = { [SYMBOLS]: symbols, [DEFINITION]: location(declaredIn) };
  const plan = finding([], { answers });
  const { whole, idOf } = await openSearch({
    ...three(),
    shared: plan,
    [name]: plan,
  });
  await spoil();
  const place = { path: "main.py", line: 0, column: 5 };
  return whole({ ...place, repository: idOf(name) });
}

test("a search of a parameter names only the asker without an environment", async () => {
  for (const folder of [fixture.svcLive, fixture.svcCopy]) {
    await rm(join(folder, ".venv"), { recursive: true });
  }
  const { searching, omitsUses, problems } = await searchOfLocal("svc-live");
  expect(searching).toEqual(["shared"]);
  expect(omitsUses).toBe(true);
  expect(problems).toEqual([
    expect.objectContaining({ name: "svc-live", command: "uv sync" }),
  ]);
});

test("a search of a parameter says once that its own repository can't be read", async () => {
  const project = join(fixture.shared, "pyproject.toml");
  const spoil = () => writeFile(project, "[project");
  const { searching, problems, failed } = await searchOfLocal("svc-live", {
    spoil,
  });
  expect(searching).toEqual(["shared", "svc-live"]);
  expect(problems).toEqual([]);
  expect(failed).toEqual([
    expect.stringMatching(/^shared: .*pyproject\.toml can't be read/),
  ]);
});

test("a search of a parameter in a copy goes on when the original can't be opened", async () => {
  const spoil = () => truncate(client, 30_000_000);
  expect(
    await searchOfLocal("svc-copy", { declaredIn: copy, spoil }),
  ).toMatchObject({ searching: ["svc-copy"], omitsUses: true, failed: [] });
});

test("a search of a parameter leaves out an asker that has a copy of its file", async () => {
  expect(await searchOfLocal("svc-copy")).toMatchObject({
    searching: ["shared"],
    omitsUses: true,
    problems: [],
    failed: [],
  });
});

test("a search names a folder that is gone, and one whose links can't be read", async () => {
  const other = join(fixture.root, "other");
  await mkdir(other);
  await writeFile(join(other, "pyproject.toml"), "[project");
  const folders = ["shared", "svc-live", "svc-copy", "other"];
  const app = await openSearch(three(), {
    folders: folders.map((name) => join(fixture.root, name)),
  });
  await rename(fixture.svcCopy, `${fixture.svcCopy}-moved`);
  const { searching, problems } = await app.whole();
  expect(searching).toEqual(["shared", "svc-live"]);
  expect(problems).toEqual([
    {
      name: "svc-copy",
      message: `The folder ${fixture.svcCopy} can't be found. Put it back if it was moved, or choose Locate or Unlink in Manage Workspaces.`,
      command: null,
    },
    {
      name: "other",
      message: expect.stringContaining("Some links of other can be missing"),
      command: null,
    },
  ]);
});

const PROJECT = '[project]\nname = "shared"\nversion = "1.0.0"\n';
const inCopyItself = "svc-copy main.py:2:9 client = [Client]()";

/** Has the file be of another package than the installed one, or of none. */
const belongsElsewhere: [string, () => Promise<unknown>][] = [
  [
    "is another package's",
    async () => {
      await writeFile(
        join(fixture.shared, "pyproject.toml"),
        `${PROJECT}[tool.uv.workspace]\nmembers = ["src"]\n`,
      );
      await writeFile(
        join(fixture.shared, "src/pyproject.toml"),
        '[project]\nname = "inner"\nversion = "1"\n',
      );
      await writeFile(
        join(fixture.shared, "uv.lock"),
        'version = 1\n[manifest]\nmembers = ["inner", "shared"]\n[[package]]\nname = "inner"\nversion = "1"\nsource = { editable = "src" }\n[[package]]\nname = "shared"\nversion = "1.0.0"\nsource = { editable = "." }\n',
      );
    },
  ],
  [
    "is in no package's record",
    () =>
      rm(
        join(
          fixture.svcCopy,
          ".venv/lib/python3.13/site-packages/shared-1.0.0.dist-info/RECORD",
        ),
      ),
  ],
];
test.each(belongsElsewhere)(
  "a search takes no installed file for a copy that %s",
  async (_, change) => {
    await change();
    const { usages } = await (await openSearch(three())).whole();
    expect(usages.sort()).toEqual([inReport, inCopyItself, inLive].sort());
  },
);

test("a search from a package without a name asks for no installed copy of it", async () => {
  await writeFile(join(fixture.shared, "pyproject.toml"), "[tool.other]\n");
  await rm(join(fixture.shared, "uv.lock"));
  await rm(join(fixture.svcLive, ".venv"), { recursive: true });
  const { usages, problems } = await (await openSearch(three())).whole();
  expect(usages.sort()).toEqual([inReport, inLive].sort());
  expect(problems).toEqual([]);
});

test("a search names the declaring repository whose packages can't be read", async () => {
  const { whole, idOf } = await openSearch(three());
  await writeFile(join(fixture.shared, "pyproject.toml"), "[project");
  const { usages, problems } = await whole({
    repository: idOf("svc-live"),
    path: "main.py",
    line: 3,
    column: 9,
  });
  expect(usages).toContain(inLive);
  expect(problems).toContainEqual({
    name: "shared",
    message: expect.stringContaining("pyproject.toml can't be read"),
    command: null,
  });
});

test.each([
  [
    "whose links can't be read",
    (middle: string) => writeFile(join(middle, "pyproject.toml"), "[project"),
    "Some links of Middle can be missing",
  ],
  [
    "whose folder is gone",
    (middle: string) => rename(middle, `${middle}-moved`),
    "can't be found. Put it back",
  ],
])("a search goes on beyond a repository %s", async (_, spoil, message) => {
  const { root, svcCopy } = fixture;
  const middle = join(root, "Middle");
  await mkdir(middle);
  const depending = async (name: string, source: string) => {
    const folder = join(root, name);
    await mkdir(folder);
    await writeFile(
      join(folder, "pyproject.toml"),
      `[project]\nname = "${name}"\nversion = "1"\ndependencies = ["middle"]\n`,
    );
    await writeFile(
      join(folder, "uv.lock"),
      `version = 1\n[[package]]\nname = "middle"\nversion = "1"\nsource = { ${source} }\n[[package]]\nname = "${name}"\nversion = "1"\nsource = { virtual = "." }\ndependencies = [{ name = "middle" }]\n`,
    );
    await cp(join(svcCopy, ".venv"), join(folder, ".venv"), {
      recursive: true,
    });
  };
  await depending("by-path", 'editable = "../Middle"');
  await depending("by-name", 'registry = "https://pypi.org/simple"');
  const names = ["shared", "Middle", "by-path", "by-name"];
  const { whole } = await openSearch(
    {
      ...three(),
      "by-path": finding([]),
      "by-name": finding([]),
      Middle: finding([]),
    },
    { folders: names.map((name) => join(root, name)) },
  );
  await spoil(middle);
  const { searching, problems } = await whole();
  expect(searching).toEqual(["by-name", "by-path", "shared"]);
  expect(problems).toEqual([
    {
      name: "Middle",
      message: expect.stringContaining(message),
      command: null,
    },
  ]);
});

test("a search asks a repository of which some links can't be read", async () => {
  const site = ".venv/lib/python3.13/site-packages";
  await writeFile(
    join(fixture.svcLive, site, "alib-1.2.0.dist-info/direct_url.json"),
    "{",
  );
  const { store, workspace, whole } = await openSearch(three());
  const { problems } = await linksOf(await store.repositoriesOf(workspace));
  expect(problems).toHaveLength(1);
  const { searching, usages, ...rest } = await whole();
  expect(searching).toEqual(["shared", "svc-copy", "svc-live"]);
  expect(usages).toContain(inLive);
  expect(rest).toMatchObject({ problems: [], failed: [] });
});

test("a search asks an overlapping repository whose links can't be read", async () => {
  const inner = join(fixture.shared, "src");
  await writeFile(
    join(inner, "pyproject.toml"),
    '[project]\nname = "in"\nversion = "1"\n',
  );
  const plans = { shared: finding([]), src: finding([]) };
  const { whole } = await openSearch(plans, {
    folders: [fixture.shared, inner],
  });
  await writeFile(join(fixture.shared, "uv.lock"), "[");
  expect(await whole()).toMatchObject({
    searching: ["shared", "src"],
    problems: [],
    failed: [expect.stringMatching(/^shared: .*uv\.lock can't be read/)],
  });
});

test("a search is asked of what uses the file when its own server fails", async () => {
  const plans = three();
  plans.shared = { exitsAtStart: true };
  const { usages, searching, failed } = await (await openSearch(plans)).whole();
  expect(usages.sort()).toEqual([inCopy, inLive].sort());
  expect(searching).toEqual(["shared", "svc-copy", "svc-live"]);
  expect(failed).toEqual([expect.stringMatching(/^shared: /)]);
});

test("a search that no server can begin fails as the first one did", async () => {
  const confused = { errors: { [DEFINITION]: "another" } };
  const nothing = finding([], { answers: { [DEFINITION]: [] } });
  const plans: Record<string, ServerPlan> = {
    ...three(),
    shared: { errors: { [DEFINITION]: "it is confused" } },
    "svc-live": confused,
    "svc-other": nothing,
    "svc-third": confused,
  };
  for (const name of ["svc-other", "svc-third"]) {
    await cp(fixture.svcLive, join(fixture.root, name), { recursive: true });
  }
  const { find, starts } = await openSearch(plans);
  await expect(find()).rejects.toThrow("it is confused");
  expect(await starts("svc-copy")).toEqual([]);
  const live = ["svc-live", "svc-other", "svc-third"];
  expect((await Promise.all(live.map(starts))).flat()).toHaveLength(2);
});

test("a search that is over asks nobody else when its server fails", async () => {
  const plans = three();
  plans.shared = { neverAnswers: DEFINITION };
  const { find, searches, got, starts } = await openSearch(plans);
  const search = randomUUID();
  const refused = expect(find(search)).rejects.toThrow(
    "The search was stopped",
  );
  await got("shared", DEFINITION);
  searches.cancel(search);
  await refused;
  expect(await starts("svc-live")).toEqual([]);
});

test("a search fails when only a copy of the file could tell more", async () => {
  const plans = three();
  plans.shared = { errors: { [DEFINITION]: "it is confused" } };
  const { shared, svcCopy } = fixture;
  const { find, starts } = await openSearch(plans, {
    folders: [shared, svcCopy],
  });
  await expect(find()).rejects.toThrow("it is confused");
  expect(await starts("svc-copy")).toEqual([]);
});

test("a search that ends while another's server is asked says so", async () => {
  const plans = three();
  plans.shared = { errors: { [DEFINITION]: "it is confused" } };
  plans["svc-live"] = { neverAnswers: DEFINITION };
  const { find, searches, got } = await openSearch(plans);
  const search = randomUUID();
  const refused = expect(find(search)).rejects.toThrow(
    "The search was stopped",
  );
  await got("svc-live", DEFINITION);
  searches.cancel(search);
  await refused;
});

test("a search names a repository for which the app itself fails", async () => {
  const { whole, store, idOf } = await openSearch(three());
  const using = store.withRepository.bind(store);
  vi.spyOn(store, "withRepository").mockImplementation(async (id, use) => {
    if (id === idOf("svc-live")) throw new Error("a mistake");
    return using(id, use);
  });
  const { usages, failed } = await whole();
  expect(usages.sort()).toEqual([inReport, inCopy].sort());
  expect(failed).toEqual([
    "svc-live: The search failed: Error: a mistake\nTry again; if it fails again, restart the app.",
  ]);
});

test("a search lists what the others find when one's server answers an error", async () => {
  const plans = three();
  plans["svc-live"] = { errors: { [REFERENCES]: "it is confused" } };
  const { usages, failed } = await (await openSearch(plans)).whole();
  expect(usages.sort()).toEqual([inReport, inCopy].sort());
  expect(failed).toEqual([expect.stringMatching(/^svc-live: .*confused/)]);
});

test("a search lists what the others find when one's server ends each time", async () => {
  const plans = three();
  plans["svc-live"] = { exitsOn: REFERENCES };
  const { usages, failed } = await (await openSearch(plans)).whole();
  expect(usages.sort()).toEqual([inReport, inCopy].sort());
  expect(failed).toEqual([expect.stringMatching(/^svc-live: /)]);
});

test("a search gives up on one repository after its time, and tells its server", async () => {
  const plans = three();
  plans["svc-live"] = { neverAnswers: REFERENCES };
  const app = await openSearch(plans, { answerMs: 700 });
  const { usages, failed } = await app.whole();
  expect(usages.sort()).toEqual([inReport, inCopy].sort());
  expect(failed).toEqual([
    "svc-live: The language server didn't give the usages within 0.7 s. Search again: it can answer faster once it knows more.",
  ]);
  await app.got("svc-live", CANCEL);
});

test.each([1, 2])(
  "a search asks no more than %i repositories at once",
  async (most) => {
    const { pool, whole } = await openSearch(three(), {
      atOnce: { python: most, rust: most },
    });
    const converse = pool.converse.bind(pool);
    let now = 0;
    let highest = 0;
    vi.spyOn(pool, "converse").mockImplementation(async (...asked) => {
      now += 1;
      highest = Math.max(highest, now);
      return converse(...asked).finally(() => {
        now -= 1;
      });
    });
    expect((await whole()).searching).toHaveLength(3);
    expect(highest).toBe(most);
  },
);

test("a search tells nothing more of a repository once its time is over", async () => {
  const file = join(fixture.shared, "src/shared/odd.py");
  await writeFile(file, "\uFEFFx = Client\n");
  const { whole, heard, received } = await openSearch(
    {
      shared: finding([], {
        answersInTurn: {
          [REFERENCES]: [[location(file, 0, 5)], [location(file, 0, 4)]],
        },
        answersLate: REFERENCES,
        lateMs: 600,
      }),
    },
    { answerMs: 900 },
  );
  const { usages, failed } = await whole();
  expect(usages).toEqual([]);
  expect(failed).toEqual([expect.stringContaining("within 0.9 s")]);
  const asked = (await received("shared")).filter(
    ({ method }) => method === REFERENCES,
  );
  expect(asked).toHaveLength(2);
  await pause(2_000);
  expect(heard.found).toEqual([]);
});

test.each([
  ["none", [], "Nothing says where this is declared"],
  ["a module", "module", "This is a module"],
])("the declaration can be %s, which is said", async (_, answer, words) => {
  const start = location(client, 0, 0);
  const { find, idOf } = await openSearch({
    shared: finding([], {
      answers: { [DEFINITION]: answer === "module" ? start : answer },
    }),
  });
  const place = {
    repository: idOf("shared"),
    path: "src/shared/report.py",
    line: 0,
    column: 6,
  };
  await expect(find(randomUUID(), place)).rejects.toThrow(words);
});

test("the declaration at the start of a file fails without its symbols", async () => {
  const { find } = await openSearch({
    shared: finding([], {
      answers: { [DEFINITION]: location(client, 0, 0) },
      errors: { [SYMBOLS]: "no symbols" },
    }),
  });
  await expect(find()).rejects.toThrow("no symbols");
});

test("the declaration can be the first name in its file", async () => {
  await writeFile(client, "Client = 1\n");
  const { whole, place } = await openSearch({
    shared: finding([], {
      answers: {
        [DEFINITION]: location(client, 0, 0),
        [SYMBOLS]: [symbol("Client", 0)],
      },
    }),
  });
  const { searching } = await whole({ ...place, column: 2 });
  expect(searching).toEqual(["shared"]);
});

test("the declaration can be several, whose usages are all listed once", async () => {
  const report = join(fixture.shared, "src/shared/report.py");
  const { whole } = await openSearch({
    shared: finding(
      [location(client), location(report, 0, 26), location(report, 2, 9)],
      {
        answers: {
          [DEFINITION]: [location(client), location(report, 0, 26)],
        },
      },
    ),
  });
  expect((await whole()).usages).toEqual([inReport]);
});

test("the declaration in an installed copy that can't be matched says why it is asked there", async () => {
  const plans = three();
  plans["svc-copy"] = {
    errors: { [SYMBOLS]: "no symbols" },
    answers: {
      [DEFINITION]: location(copy),
      [REFERENCES]: [location(join(fixture.svcCopy, "main.py"), 2, 9)],
    },
  };
  const { whole, idOf } = await openSearch(plans);
  const { usages, searching, problems } = await whole({
    repository: idOf("svc-copy"),
    path: "main.py",
    line: 2,
    column: 9,
  });
  expect(usages).toEqual(["svc-copy main.py:2:9 client = [Client]()"]);
  expect(searching).toEqual(["svc-copy"]);
  expect(problems).toContainEqual({
    name: "svc-copy",
    message: expect.stringContaining("no symbols"),
    command: null,
  });
});

test("the declaration in the standard library's own file isn't searched for", async () => {
  const { svcCopy, root } = fixture;
  const home = join(root, "python");
  const os = join(home, "lib/python3.13/os.py");
  await mkdir(join(home, "bin"), { recursive: true });
  await mkdir(join(home, "lib/python3.13"), { recursive: true });
  await writeFile(join(home, "bin/python3.13"), "");
  await writeFile(os, "name = 1\n\nclass Client: ...\n");
  await writeFile(
    join(svcCopy, ".venv/pyvenv.cfg"),
    `home = ${join(home, "bin")}\nversion_info = 3.13.0\n`,
  );
  const plans = three();
  plans["svc-copy"] = finding([], {
    answers: { [DEFINITION]: location(os, 2, 6) },
  });
  const { find, idOf } = await openSearch(plans);
  const place = {
    repository: idOf("svc-copy"),
    path: "main.py",
    line: 2,
    column: 9,
  };
  await expect(find(randomUUID(), place)).rejects.toThrow(
    /os\.py is a file of Python itself/,
  );
});

test("the declaration in ty's stubs is asked at in every Python repository", async () => {
  const { root, svcCopy, svcLive } = fixture;
  const stub = join(stubsIn(join(root, "caches")), "stdlib/builtins.pyi");
  await mkdir(join(stub, ".."), { recursive: true });
  await writeFile(stub, "class Client: ...\n");
  await rm(join(svcCopy, ".venv"), { recursive: true });
  const answers = { [DEFINITION]: location(stub) };
  const { whole, idOf } = await openSearch({
    shared: finding([location(stub), location(client, 0, 6)], { answers }),
    "svc-copy": finding([location(join(svcCopy, "main.py"), 2, 9)], {
      answers,
    }),
    "svc-live": finding([location(join(svcLive, "main.py"), 3, 9)], {
      answers,
    }),
  });
  const { usages, searching, problems } = await whole({
    repository: idOf("svc-copy"),
    path: "main.py",
    line: 2,
    column: 9,
  });
  expect(searching).toEqual(["shared", "svc-copy", "svc-live"]);
  expect(problems).toEqual([]);
  expect(usages.sort()).toEqual([
    "shared src/shared/client.py:0:6 class [Client]:",
    "svc-copy main.py:2:9 client = [Client]()",
    inLive,
  ]);
});

const waiting = () => ({
  shared: finding([], { neverAnswers: REFERENCES }),
});

/** Does something between finding the declaration and planning the search. */
function beforePlanned(store: WorkspaceStore, change: () => unknown) {
  const around = store.repositoriesAround.bind(store);
  let calls = 0;
  vi.spyOn(store, "repositoriesAround").mockImplementation(async (each) => {
    calls += 1;
    if (calls === 2) await change();
    return around(each);
  });
}

test.each([
  ["is gone", () => rm(client), "client.py is gone. Put it back"],
  ["was cut", () => writeFile(client, ""), "It may have changed"],
])(
  "the declaration whose file %s meanwhile fails the search",
  async (_, change, message) => {
    const { find, store } = await openSearch(three());
    beforePlanned(store, change);
    await expect(find()).rejects.toThrow(message);
  },
);

test("the declaration whose repository was unlinked meanwhile fails the search", async () => {
  const { find, store, idOf } = await openSearch(three());
  beforePlanned(store, () => store.unlink(idOf("shared")));
  const place = {
    repository: idOf("svc-live"),
    path: "main.py",
    line: 3,
    column: 9,
  };
  await expect(find(randomUUID(), place)).rejects.toThrow(
    "The repository was unlinked while its declaration was found. Search again from another one.",
  );
});

test("the end of a search by its cancel reaches the server, and nothing more is told", async () => {
  const { find, searches, got, heard } = await openSearch(waiting());
  const { search } = await find();
  await got("shared", REFERENCES);
  searches.cancel(search);
  await got("shared", CANCEL);
  expect(heard.finishedOf(search)).toEqual([]);
});

test("the end of a search isn't brought by the cancel of another", async () => {
  const { find, searches, heard } = await openSearch(waiting());
  const { search } = await find();
  searches.cancel(randomUUID());
  searches.stop();
  expect(heard.finishedOf(search)).toHaveLength(1);
});

test("the end of a search by the next one reaches the server, and nothing more is told of it", async () => {
  const { find, got, heard } = await openSearch(waiting());
  const { search } = await find();
  await got("shared", REFERENCES);
  const next = await find();
  await got("shared", CANCEL);
  expect(heard.finishedOf(search)).toEqual([]);
  expect(next.searching).toEqual(["shared"]);
});

test("the end of a search by the app is told for each repository that goes on", async () => {
  const { find, searches, got, heard, idOf } = await openSearch(waiting());
  const { search } = await find();
  await got("shared", REFERENCES);
  searches.stop();
  await got("shared", CANCEL);
  searches.stop();
  expect(heard.finishedOf(search)).toEqual([
    {
      search,
      repository: idOf("shared"),
      problem: {
        message:
          "The search was stopped before this repository was finished: the workspace changed. Search again.",
        command: null,
      },
      omitted: 0,
    },
  ]);
});

test("the end of a search while its declaration is looked for fails it", async () => {
  const { find, searches, got } = await openSearch({
    shared: { neverAnswers: DEFINITION },
  });
  const search = randomUUID();
  const found = find(search);
  const refused = expect(found).rejects.toThrow("The search was stopped");
  await got("shared", DEFINITION);
  searches.cancel(search);
  await refused;
  await got("shared", CANCEL);
});

test("the end of a search while it is planned asks no server", async () => {
  const { find, searches, store, received } = await openSearch(three());
  const search = randomUUID();
  beforePlanned(store, () => searches.cancel(search));
  await expect(find(search)).rejects.toThrow("The search was stopped");
  const asked = (await received("shared")).map(({ method }) => method);
  expect(asked).not.toContain(REFERENCES);
});

test("the end of a search after it was finished tells nothing", async () => {
  const { whole, searches, heard } = await openSearch(three());
  await whole();
  const told = heard.finished.length;
  searches.stop();
  expect(heard.finished).toHaveLength(told);
});

const many = async (count: number) => {
  const file = join(fixture.shared, "src/shared/many.py");
  await writeFile(file, "Client\n".repeat(count));
  return Array.from({ length: count }, (_, line) => location(file, line, 0));
};

test.each([
  [2, 2, 1],
  [3, 3, 0],
  [4, 3, 0],
])("the most usages of a search are %i", async (mostUsages, given, omitted) => {
  const { whole } = await openSearch(
    { shared: finding(await many(3)) },
    { mostUsages },
  );
  const told = await whole();
  expect(told.usages).toHaveLength(given);
  expect(told.omitted).toBe(omitted);
});

test("the most usages aren't counted again when another server knows them too", async () => {
  const found = await many(3);
  const plans = { shared: finding(found), "svc-live": finding(found) };
  const { whole } = await openSearch(plans, { mostUsages: 2 });
  const { usages, omitted } = await whole();
  expect(usages).toHaveLength(2);
  expect(omitted).toBe(1);
});

test("the most usages leave no further file to read", async () => {
  const found = await many(2);
  const report = join(fixture.shared, "src/shared/report.py");
  const { whole } = await openSearch(
    { shared: finding([...found, location(report, 2, 9)]) },
    { mostUsages: 2 },
  );
  vi.mocked(fs.open).mockClear();
  expect((await whole()).omitted).toBe(1);
  const read = vi.mocked(fs.open).mock.calls.map(([path]) => path);
  expect(read).not.toContain(report);
});

test.each([
  [500, [500]],
  [501, [500, 1]],
])("the most usages in one message are 500 of %i", async (count, sizes) => {
  const { whole, heard } = await openSearch({
    shared: finding(await many(count)),
  });
  await whole();
  expect(heard.found.map(({ usages }) => usages.length)).toEqual(sizes);
});

/** What is found in one file of `shared` with this content. */
async function foundIn(
  content: string | Uint8Array,
  usages: [line: number, column: number][],
  more: ServerPlan = {},
) {
  const file = join(fixture.shared, "src/shared/odd.py");
  await writeFile(file, content);
  const app = await openSearch({
    shared: finding(
      usages.map(([line, column]) => location(file, line, column)),
      more,
    ),
  });
  return { file, app, ...(await app.whole()) };
}

test("a file with usages is read once for all of them", async () => {
  const file = join(fixture.shared, "src/shared/odd.py");
  vi.mocked(fs.open).mockClear();
  const { usages } = await foundIn("Client Client\nClient\n", [
    [1, 0],
    [0, 7],
    [0, 0],
    [0, 0],
  ]);
  expect(usages).toHaveLength(3);
  const reads = vi.mocked(fs.open).mock.calls.filter(([path]) => path === file);
  expect(reads).toHaveLength(1);
});

test("a file with usages shows the name after an emoji", async () => {
  const { usages } = await foundIn("    x = '🐍' + Client()\n", [[0, 15]]);
  expect(usages).toEqual([
    "shared src/shared/odd.py:0:15 x = '🐍' + [Client]()",
  ]);
});

test("a file with usages can hold a usage over two lines, or one beyond its text", async () => {
  const file = join(fixture.shared, "src/shared/odd.py");
  await writeFile(file, "a = Client\n");
  const start = { line: 0, character: 4 };
  const { whole } = await openSearch({
    shared: finding([
      {
        uri: pathToFileURL(file).href,
        range: { start, end: { line: 1, character: 0 } },
      },
      location(file, 0, 10),
      location(file, 0, 11),
      location(file, 9, 0),
    ]),
  });
  expect((await whole()).usages).toEqual([
    "shared src/shared/odd.py:0:4 a = [Client]",
  ]);
});

test("a file with usages that is gone is left out, and nothing is said", async () => {
  const { usages, failed } = await openSearch({
    shared: finding([
      location(join(fixture.shared, "gone.py")),
      location(join(fixture.shared, "src/shared/report.py"), 2, 9),
    ]),
  }).then(({ whole }) => whole());
  expect(usages).toEqual([inReport]);
  expect(failed).toEqual([]);
});

test("a file with usages that is too large is named, and the others are listed", async () => {
  const { shared } = fixture;
  const large = join(shared, "a.py");
  await writeFile(large, "");
  await truncate(large, 20_000_001);
  const report = location(join(shared, "src/shared/report.py"), 2, 9);
  const one = await openSearch({
    shared: finding([location(large), report]),
  });
  const first = await one.whole();
  expect(first.usages).toEqual([inReport]);
  expect(first.failed).toEqual([
    `shared: ${large} is too large, so the app doesn't open it. Open another file.`,
  ]);
});

test("a file with usages that can't be read beside others says so", async () => {
  const { shared } = fixture;
  const [one, other] = [join(shared, "a.py"), join(shared, "b.py")];
  await writeFile(one, Buffer.from([0, 1]));
  await writeFile(other, Buffer.from([0, 1]));
  const { whole } = await openSearch({
    shared: finding([location(other), location(one)]),
  });
  expect((await whole()).failed).toEqual([
    `shared: ${one} isn't text, so the app doesn't open it. Open another file. (1 more file can't be read.)`,
  ]);
});

test("a file with usages through a link or with an address of nothing is where it leads to", async () => {
  const link = join(fixture.svcLive, "link.py");
  const report = join(fixture.shared, "src/shared/report.py");
  await symlink(report, link);
  const { whole } = await openSearch({
    shared: finding([
      location(link, 2, 9),
      { ...location(link), uri: "untitled:one" },
      location("/etc/hosts"),
    ]),
  });
  expect((await whole()).usages).toEqual([inReport]);
});

const MARK = "\uFEFF";
test.each([
  ["a byte order mark", `${MARK}x = Client\n`, [0, 5], [0, 4]],
  ["a line that ends with a CR alone", "x\ry = Client\n", [0, 6], [1, 4]],
] as const)(
  "with %s is asked about as the page counts",
  async (_, text, first, then) => {
    const file = join(fixture.shared, "src/shared/odd.py");
    const report = location(join(fixture.shared, "src/shared/report.py"), 2, 9);
    const { usages, app } = await foundIn(text, [], {
      answersInTurn: {
        [REFERENCES]: [
          [location(file, ...first), report],
          [location(file, ...then), report],
        ],
      },
    });
    expect(usages.sort()).toEqual(
      [
        `shared src/shared/odd.py:${then[0]}:${then[1]} ${text.at(-11)} = [Client]`,
        inReport,
      ].sort(),
    );
    const opened = (await app.received("shared")).filter(
      ({ method }) => method === "textDocument/didOpen",
    );
    expect(JSON.stringify(opened)).toContain("odd.py");
  },
);

test("a file with usages on its first line under another name isn't asked about for ever", async () => {
  const { usages, app } = await foundIn("Other1\n", [[0, 0]]);
  expect(usages).toEqual(["shared src/shared/odd.py:0:0 [Other1]"]);
  const asked = (await app.received("shared")).filter(
    ({ method }) => method === REFERENCES,
  );
  expect(asked).toHaveLength(2);
});

test("lists a usage in overlapping folders once", async () => {
  const inner = join(fixture.shared, "src");
  const report = join(inner, "shared/report.py");
  const outside = join(fixture.shared, "run.py");
  await writeFile(outside, "x = Client\n");
  await writeFile(
    join(inner, "pyproject.toml"),
    '[project]\nname = "in"\nversion = "1"\n',
  );
  const plans = {
    shared: finding([location(outside, 0, 4), location(report, 2, 9)]),
    src: finding([location(report, 2, 9)]),
  };
  const { whole, idOf } = await openSearch(plans, {
    folders: [fixture.shared, inner],
  });
  const { usages, searching } = await whole({
    repository: idOf("src"),
    path: "shared/client.py",
    line: 0,
    column: 6,
  });
  expect(searching).toEqual(["shared", "src"]);
  expect(usages.sort()).toEqual([
    "shared run.py:0:4 x = [Client]",
    "src shared/report.py:2:9 client = [Client]()",
  ]);
});
