import { realpathSync } from "node:fs";
import * as fs from "node:fs/promises";
import { symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { declarationsAt } from "../desktop/navigation/declaration.ts";
import { signatureAt } from "../desktop/navigation/hover.ts";
import { launchTy } from "../desktop/servers/launch.ts";
import { ServerPool } from "../desktop/servers/pool.ts";
import { WorkspaceStore } from "../desktop/workspaces.ts";
import { type Fixture, makeFixture } from "./support/fixture.ts";
import { REAL_SYSTEM_MS, SYSTEM_WAIT } from "./support/limits.ts";
import {
  type ServerPlan,
  type StandInServer,
  standInServer,
} from "./support/servers.ts";
import { silentFolders } from "./support/silent-folders.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

vi.mock("node:fs/promises", { spy: true });

const DEFINITION = "textDocument/definition";
const SYMBOLS = "textDocument/documentSymbol";
const PACKAGES = ".venv/lib/python3.13/site-packages";

let fixture: Fixture;
let copy: string;

beforeEach(async () => {
  fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
  copy = join(fixture.svcCopy, PACKAGES, "shared/client.py");
});

const at = (line: number, character: number) => ({
  start: { line, character },
  end: { line, character: character + 6 },
});
const location = (path: string, line = 0, character = 6) => ({
  uri: pathToFileURL(path).href,
  range: at(line, character),
});

interface Limits {
  folderMs?: number;
  diskMs?: number;
  answerMs?: number;
  matchMs?: number;
  goneMs?: number;
}

/** Asks from the use of `Client` in `svc-copy`, of a server with these plans. */
async function openStandIn(
  plans: ServerPlan[],
  { folderMs = 5_000, ...limits }: Limits = {},
) {
  const { root, shared, svcCopy } = fixture;
  const server = await standInServer(join(root, "server"), plans);
  const store = new WorkspaceStore(join(root, "data"), folderMs);
  const { id: workspace } = await store.create("Tools");
  const { id: added } = await store.add(workspace, shared);
  const { id: repository } = await store.add(workspace, svcCopy);
  const caches = join(root, "caches");
  const servers = new ServerPool(
    {
      python: (found, signal) =>
        launchTy(server.program, caches, found, signal),
      rust: () => Promise.reject(new Error("No Rust here.")),
    },
    () => {},
  );
  onTestFinished(() => servers.stopAll());
  const place = { repository, path: "main.py", line: 2, column: 9 };
  return {
    server,
    servers,
    store,
    added,
    repository,
    ask: () => declarationsAt({ store, servers, caches, ...limits }, place),
    hover: () => signatureAt({ store, servers, caches, ...limits }, place),
  };
}

const own = (repository: string, path = "main.py", line = 0, column = 6) => ({
  place: { repository, path, line, column },
  installedCopy: null,
  problem: null,
});

const answers = (answer: unknown): ServerPlan[] => [
  { answers: { [DEFINITION]: answer } },
];

describe("a server's answer", () => {
  test("can be one place", async () => {
    const main = join(fixture.svcCopy, "main.py");
    const { ask, repository } = await openStandIn(answers(location(main)));
    expect(await ask()).toEqual([own(repository)]);
  });

  test("can be several places, in its order and each once", async () => {
    const main = join(fixture.svcCopy, "main.py");
    const { ask, repository } = await openStandIn(
      answers([location(main, 3, 0), location(main), location(main, 3, 0)]),
    );
    expect(await ask()).toEqual([
      own(repository, "main.py", 3, 0),
      own(repository),
    ]);
  });

  test("opens a link in a repository as the file it leads to", async () => {
    const link = join(fixture.svcCopy, "link.py");
    await symlink(join(fixture.shared, "src/shared/client.py"), link);
    const { ask, added } = await openStandIn(answers([location(link)]));
    expect(await ask()).toEqual([own(added, "src/shared/client.py")]);
  });

  test.each([
    [
      "isn't a file's",
      () => "untitled:one",
      "The declaration is at untitled:one, which isn't a file on this computer, so the app can't open it. Search by its name to see where else it is declared.",
    ],
    [
      "is a file's on another computer",
      () => "file://there/a.py",
      "file://there/a.py",
    ],
    ["has a zero character", () => "file:///a%00b.py", "file:///a%00b.py"],
    [
      "is outside",
      () => pathToFileURL("/etc/hosts").href,
      "/etc/hosts is outside",
    ],
    ["is a folder's", () => pathToFileURL(fixture.shared).href, "isn't a file"],
    [
      "names no file",
      () => pathToFileURL(join(fixture.shared, "a.py")).href,
      "is gone",
    ],
  ])("whose address %s is an error that names it", async (_, uri, named) => {
    const { ask } = await openStandIn(
      answers([{ uri: uri(), range: at(0, 0) }]),
      { goneMs: 0 },
    );
    await expect(ask()).rejects.toThrow(named);
  });
});

describe("a declaration that can't be opened beside others", () => {
  const why = `Another declaration can't be opened: ${realpathSync("/etc/hosts")} is outside`;

  test("is told once, at the first of them", async () => {
    const main = join(fixture.svcCopy, "main.py");
    const { ask, repository } = await openStandIn(
      answers([location("/etc/hosts"), location(main), location(main, 3, 0)]),
    );
    expect(await ask()).toEqual([
      { ...own(repository), problem: expect.stringContaining(why) },
      own(repository, "main.py", 3, 0),
    ]);
  });

  test("is told after what else the first says", async () => {
    const { ask, repository } = await openStandIn([
      {
        errors: { [SYMBOLS]: "no symbols" },
        answers: { [DEFINITION]: [location("/etc/hosts"), location(copy)] },
      },
    ]);
    const [first] = await ask();
    expect(first?.place).toEqual(own(repository, copy).place);
    expect(first?.problem).toMatch(/no symbols.* Another declaration can't/);
  });
});

test("a jump that was given up starts no server", async () => {
  const { ask, server, store } = await openStandIn(answers([]), {
    diskMs: 300,
  });
  const isGivenUp = Promise.withResolvers<void>();
  const around = store.repositoriesAround.bind(store);
  vi.spyOn(store, "repositoriesAround").mockImplementation(async (each) => {
    await isGivenUp.promise;
    return around(each);
  });
  const inRepository = vi.spyOn(store, "withRepository");
  await expect(ask()).rejects.toThrow("0.3 s");
  isGivenUp.resolve();
  await vi.waitFor(
    () => expect(inRepository).toHaveBeenCalledTimes(2),
    SYSTEM_WAIT,
  );
  await pause(500);
  expect(await server.starts()).toEqual([]);
});

test("opens what the server names last, though it names another file each time", async () => {
  const { svcCopy } = fixture;
  const names = ["one.py", "two.py", "three.py", "four.py"];
  for (const name of names) await writeFile(join(svcCopy, name), "name = 1\n");
  const turns = names.map((name) => [location(join(svcCopy, name))]);
  const { ask, repository } = await openStandIn([
    { answersInTurn: { [DEFINITION]: turns } },
  ]);
  expect(await ask()).toEqual([own(repository, "three.py")]);
});

const asksOf = async (server: StandInServer) =>
  (await server.received()).filter(({ method }) => method === DEFINITION);

describe("a file that is gone but that the server still names", () => {
  test.each([0, 1, 2, 5])(
    "is told once, and asked for again: %i more times it is named",
    async (more) => {
      const gone = location(join(fixture.shared, "gone.py"));
      const { ask, server } = await openStandIn([
        {
          answersInTurn: {
            [DEFINITION]: [...Array(1 + more).fill([gone]), []],
          },
        },
      ]);
      expect(await ask()).toEqual([]);
      expect(await asksOf(server)).toHaveLength(2 + more);
      const told = (await server.received()).filter(({ method }) =>
        method?.endsWith("Files"),
      );
      expect(told.map(({ params }) => params)).toEqual([
        { changes: [{ uri: gone.uri, type: 3 }] },
      ]);
    },
  );

  test("leaves as many rounds for the files that it names then", async () => {
    const { shared, svcCopy } = fixture;
    const gone = location(join(shared, "gone.py"));
    const main = location(join(svcCopy, "main.py"));
    const turns = [[gone], [gone], [gone], [gone], [location(copy)], [main]];
    const { ask, repository } = await openStandIn([
      { answersInTurn: { [DEFINITION]: turns } },
    ]);
    expect(await ask()).toEqual([own(repository)]);
  });

  test("is an error once the time for it is over", async () => {
    const gone = location(join(fixture.shared, "gone.py"));
    const { ask, server } = await openStandIn(answers([gone]), {
      goneMs: 300,
    });
    await expect(ask()).rejects.toThrow("is gone");
    const { length } = await asksOf(server);
    expect(length).toBeGreaterThan(2);
    expect(length).toBeLessThanOrEqual(8);
  });

  test("isn't asked for any more once the jump's own time is over", async () => {
    const gone = location(join(fixture.shared, "gone.py"));
    const { ask, server } = await openStandIn(answers([gone]), {
      answerMs: 400,
    });
    await expect(ask()).rejects.toThrow("within 0.4 s");
    const { length } = await asksOf(server);
    await pause(300);
    expect((await asksOf(server)).length).toBeLessThanOrEqual(length + 1);
  });
});

test("a file that was gone is where it is declared once it is back", async () => {
  const path = join(fixture.shared, "back.py");
  const { ask, server, added } = await openStandIn(answers([location(path)]));
  const bringBack = async () => {
    await expect
      .poll(async () => (await asksOf(server)).length, SYSTEM_WAIT)
      .toBeGreaterThan(2);
    await writeFile(path, "class Client: ...\n");
  };
  const [found] = await Promise.all([ask(), bringBack()]);
  expect(found).toEqual([own(added, "back.py")]);
  const received = await server.received();
  const opened = received.findIndex(
    ({ method, params }) =>
      method === "textDocument/didOpen" &&
      JSON.stringify(params).includes("back.py"),
  );
  expect(opened).toBeGreaterThan(0);
  expect(received.slice(opened).map(({ method }) => method)).toContain(
    DEFINITION,
  );
});

test("a file that is gone is asked for again after the app was blocked", async () => {
  const { shared, svcCopy } = fixture;
  const gone = location(join(shared, "gone.py"));
  const main = location(join(svcCopy, "main.py"));
  const answersInTurn = { [DEFINITION]: Array(20).fill([gone]) };
  const { ask, repository, server } = await openStandIn(
    [{ answersInTurn, answers: { [DEFINITION]: [main] } }],
    { goneMs: 10_000, answerMs: 20_000 },
  );
  const now = performance.now.bind(performance);
  const clock = vi.spyOn(performance, "now");
  onTestFinished(() => clock.mockRestore());
  const skipOnceAskedThrice = async () => {
    await vi.waitUntil(async () => (await asksOf(server)).length > 2, {
      ...SYSTEM_WAIT,
      interval: 5,
    });
    clock.mockImplementation(() => now() + 30_000);
  };
  const [found] = await Promise.all([ask(), skipOnceAskedThrice()]);
  expect(found).toEqual([own(repository)]);
});

describe("a copy that can't be matched in time or at all", () => {
  test.each([
    ["fails", { errors: { [SYMBOLS]: "no symbols" } }, "no symbols"],
    [
      "is slow",
      { neverAnswers: SYMBOLS },
      "The source in the workspace wasn't found within 0.5 s, so this is the installed copy.",
    ],
  ])("opens itself and says why when the server %s", async (_, plan, why) => {
    const { ask, repository } = await openStandIn(
      [{ ...plan, answers: { [DEFINITION]: [location(copy)] } }],
      { matchMs: 500 },
    );
    expect(await ask()).toEqual([
      { ...own(repository, copy), problem: expect.stringContaining(why) },
    ]);
  });
});

test("a copy opens itself at once and says why if its repository's disk doesn't answer, which one question asks", async () => {
  const { shared } = fixture;
  const { ask, repository } = await openStandIn(answers([location(copy)]), {
    folderMs: 500,
    matchMs: 2 * REAL_SYSTEM_MS,
  });
  const never = new Promise<never>(() => {});
  const silent = await silentFolders();
  silent.set(shared, () => never);
  const disk = await vi.importActual<typeof fs>("node:fs/promises");
  vi.mocked(fs.open).mockImplementation((path, ...rest) =>
    String(path).startsWith(shared) ? never : disk.open(path, ...rest),
  );
  vi.mocked(fs.realpath).mockClear();
  vi.mocked(fs.open).mockClear();
  onTestFinished(() => {
    vi.mocked(fs.realpath).mockReset();
    vi.mocked(fs.open).mockReset();
  });
  const problem = `The folder ${shared} can't be opened now, so this is the installed copy. Put the folder back, or connect its disk again, then jump again.`;
  for (let jump = 1; jump <= 5; jump += 1) {
    expect(await ask()).toEqual([{ ...own(repository, copy), problem }]);
  }
  const asked = [
    ...vi.mocked(fs.realpath).mock.calls,
    ...vi.mocked(fs.open).mock.calls,
  ]
    .map(([path]) => String(path))
    .filter((path) => path.startsWith(shared));
  expect(asked).toEqual([shared]);
});

test("a definition that doesn't come is an error once the time is over", async () => {
  const { ask } = await openStandIn([{ neverAnswers: DEFINITION }], {
    answerMs: 300,
  });
  await expect(ask()).rejects.toThrow("0.3 s");
});

test("a repository that is removed while a jump waits ends it", async () => {
  const { ask, store, servers, server, repository } = await openStandIn([
    { neverAnswers: DEFINITION },
  ]);
  const waiting = expect(ask()).rejects.toThrow(
    "removed from the workspace or located",
  );
  await vi.waitFor(
    async () =>
      expect(
        (await server.received()).some(({ method }) => method === DEFINITION),
      ).toBe(true),
    SYSTEM_WAIT,
  );
  await store.drop(repository);
  servers.forget(repository);
  await waiting;
});

test("the asked file is open in the server that answers after a crash", async () => {
  const main = join(fixture.svcCopy, "main.py");
  const { ask, server, repository } = await openStandIn([
    { exitsOn: DEFINITION },
    { answers: { [DEFINITION]: [location(main)] } },
  ]);
  expect(await ask()).toEqual([own(repository)]);
  const methods = (await server.received()).map(({ method }) => method);
  const second = methods.slice(methods.lastIndexOf("initialize"));
  expect(second.indexOf("textDocument/didOpen")).toBeGreaterThan(0);
  expect(second.indexOf("textDocument/didOpen")).toBeLessThan(
    second.indexOf(DEFINITION),
  );
  expect(await server.starts()).toHaveLength(2);
});

describe("the signature at a place", () => {
  const HOVER = "textDocument/hover";
  const contents = { kind: "plaintext", value: "class Client" };

  test("is asked of the text that is on disk now", async () => {
    const { server, hover } = await openStandIn([
      { answers: { [HOVER]: { contents } } },
    ]);
    expect(await hover()).toBe("class Client");
    const main = pathToFileURL(join(fixture.svcCopy, "main.py")).href;
    const received = await server.received();
    expect(received.find(({ method }) => method === HOVER)?.params).toEqual({
      textDocument: { uri: main },
      position: { line: 2, character: 9 },
    });
    await expect
      .poll(
        async () => (await server.received()).map(({ method }) => method),
        SYSTEM_WAIT,
      )
      .toEqual(
        expect.arrayContaining([
          "textDocument/didOpen",
          "textDocument/didClose",
        ]),
      );
  });

  test("is given up when the server doesn't answer in time", async () => {
    const { hover } = await openStandIn([{ neverAnswers: HOVER }], {
      answerMs: 200,
    });
    await expect(hover()).rejects.toThrow("within 0.2 s");
  });

  test("is given up when the disk doesn't answer in time", async () => {
    const { hover, server } = await openStandIn([{}], { diskMs: 200 });
    (await silentFolders()).set(fixture.svcCopy, () => new Promise(() => {}));
    await expect(hover()).rejects.toThrow("longer than 0.2 s");
    expect(await server.starts()).toEqual([]);
  });
});
