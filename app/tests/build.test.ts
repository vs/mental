import { type ChildProcess, execFileSync } from "node:child_process";
import {
  chmod,
  cp,
  mkdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import * as fc from "fast-check";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { Builds } from "../desktop/builds/build.ts";
import { dispatch } from "../desktop/dispatch.ts";
import { desktopHandlers } from "../desktop/handlers.ts";
import { mentalcPath } from "../desktop/tools.ts";
import type { Build, BuildEnd } from "../host/contract.ts";
import { type Fixture, makeFixture } from "./support/fixture.ts";
import { untilSo } from "./support/heard-events.ts";
import { REAL_SYSTEM_MS, SYSTEM_WAIT } from "./support/limits.ts";
import { linkFolders } from "./support/linked-folders.ts";
import { assertOnDisk } from "./support/on-disk.ts";
import { expectEnded, startedByAnother } from "./support/stand-in.ts";
import {
  type Built,
  recording,
  standInMentalc,
} from "./support/stand-in-mentalc.ts";
import { standInWindows } from "./support/stand-in-windows.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

let fixture: Fixture;
/** Where the stand-in for `mentalc` is. */
let programs: string;

beforeEach(async () => {
  fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
  programs = join(fixture.root, "programs");
  await mkdir(programs);
  vi.stubEnv("SHELL", "/usr/bin/false");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

/** Every build that is told of, and a wait for the end of the newest. */
function heardBuilds() {
  const heard: Build[] = [];
  const { look, until } = untilSo();
  return {
    heard,
    tell(build: Build) {
      heard.push(build);
      look();
    },
    async ends(count = 1): Promise<BuildEnd[]> {
      const ended = () => heard.flatMap(({ end }) => (end ? [end] : []));
      await until(() => ended().length >= count);
      return ended();
    },
  };
}

/** The desktop part, with these folders linked and this `mentalc`. */
async function appWith(
  mentalc: string,
  folders = [fixture.shared],
  limitMs?: number,
) {
  const { store, idOf, workspace } = await linkFolders(fixture.root, folders);
  const { heard, tell, ends } = heardBuilds();
  const { handlers, stop } = desktopHandlers(
    store,
    standInWindows({
      send: (event, payload) => {
        if (event === "build.changed") tell(payload as Build);
      },
      pickFolder: async () => {
        const picked = join(fixture.root, "picked");
        await symlink(fixture.tool, picked);
        return picked;
      },
    }),
    { mentalc, limitMs },
  );
  onTestFinished(stop);
  const start = (repository: string) =>
    dispatch(handlers, "build.start", { repository });
  const list = () => handlers["build.list"]({});
  return { store, workspace, handlers, idOf, heard, ends, start, list };
}

/** How a build ends whose `mentalc` does what is given. */
async function endOf(
  built: Built,
  limits?: ConstructorParameters<typeof Builds>[2],
): Promise<BuildEnd> {
  const { path } = await standInMentalc(programs, built);
  const { tell, ends } = heardBuilds();
  const builds = new Builds(path, tell, limits);
  builds.start({ id: "one", path: fixture.shared }, "/usr/bin:/bin");
  const [end] = await ends();
  return end as BuildEnd;
}

const inTerminal = () =>
  `cd '${fixture.shared}' && '${join(programs, "mentalc")}' build`;

test("F10 builds a model", async () => {
  const { path, finish, runs } = await standInMentalc(programs, {}, true);
  const app = await appWith(path);
  const shared = app.idOf("shared");
  const before = Date.now();
  expect(await app.start(shared)).toEqual({ ok: true, value: undefined });
  const [running] = await app.list();
  expect(running).toEqual({
    path: fixture.shared,
    startedAt: expect.any(Number),
    end: null,
  });
  expect(running?.startedAt).toBeGreaterThanOrEqual(before);
  expect(running?.startedAt).toBeLessThanOrEqual(Date.now());
  expect(app.heard).toEqual([running]);
  expect(await app.start(shared)).toEqual({
    ok: false,
    error: {
      category: "validation",
      message: `A model is being built in ${fixture.shared} already. Wait until that build has ended, then build again.`,
    },
  });

  await finish();
  const [end] = await app.ends();
  expect(await app.list()).toEqual([{ ...running, end }]);
  const recorded = (await readFile(recording, "utf8")).trimEnd().split("\n");
  if (end?.kind !== "finished") throw new Error("The build failed.");
  expect(end).toMatchObject({ code: 0, hasModel: true });
  expect(end.problems.map(({ code, message }) => ({ code, message }))).toEqual(
    recorded.map((line) => {
      const { code, message } = JSON.parse(line);
      return { code, message };
    }),
  );
  expect(await runs()).toEqual([
    {
      pid: expect.any(Number),
      cwd: fixture.shared,
      args: "build --json",
      programs: expect.stringContaining("/opt/homebrew/bin"),
    },
  ]);
});

/** The code and place of the first four problems of report-jobs. */
const firstFour = [
  ["outcome-unhandled", { path: "src/app/api.py", line: 30, column: 0 }],
  ["state-stranded", null],
  ["config-optional", { path: "src/app/tasks.py", line: 21, column: 0 }],
  ["move-race", { path: "src/app/tasks.py", line: 31, column: 0 }],
];

test("four of the five recorded problems get their place from an anchor", async () => {
  const lines = (await readFile(recording, "utf8")).trimEnd().split("\n");
  const sites: Record<string, [string, number]> = {
    "outcome-unhandled": ["src/app/api.py", 31],
    "config-optional": ["src/app/tasks.py", 22],
    "move-race": ["src/app/tasks.py", 32],
  };
  await mkdir(join(fixture.shared, ".mental"));
  const anchors = lines.flatMap((line) => {
    const { id, code } = JSON.parse(line);
    const [path, first] = sites[code] ?? [];
    return path ? [JSON.stringify({ id, path, lines: [first, first] })] : [];
  });
  const file = join(fixture.shared, ".mental/anchors.jsonl");
  await writeFile(file, `${anchors.join("\n")}\n`);
  const end = await endOf({});
  if (end.kind !== "finished") throw new Error("The build failed.");
  expect(end.whyUnplaced).toBeNull();
  expect(end.problems.map(({ code, place }) => [code, place])).toEqual([
    ...firstFour,
    ["move-race", { path: "src/app/tasks.py", line: 31, column: 0 }],
  ]);
});

const noProject =
  "`pyproject.toml` has no `[project]` table and no `[tool.uv.workspace]`, so it is neither a project nor a workspace";

describe("whether there is a model", () => {
  const project = `${JSON.stringify({ code: "project-invalid", message: noProject })}\n`;

  test("errors in the project and no records", async () => {
    const ending = "/bin/rm .mental/model/*; /bin/rmdir .mental/model";
    const end = await endOf({ printed: project, exit: 1, ending });
    expect(end).toEqual({
      kind: "finished",
      code: 1,
      problems: [{ code: "project-invalid", message: noProject, place: null }],
      hasModel: false,
      whyUnplaced: null,
    });
  });

  test.each([
    ["a file of records", { "a.jsonl": "{}" }, true],
    ["files without a record", { "action.jsonl": "", "b.jsonl": "" }, false],
    ["files of another kind", { "action.jsonl": "", "f.json": "{}" }, false],
  ])("%s", async (_, model, hasModel) => {
    const end = await endOf({ printed: project, exit: 1, model });
    expect(end).toMatchObject({ kind: "finished", hasModel });
  });

  test("a model that can't be read fails the build", async () => {
    const at = join(fixture.shared, ".mental/model");
    const end = await endOf({ ending: "/bin/chmod 000 .mental/model" });
    await chmod(at, 0o755);
    expect(end).toEqual({
      kind: "failed",
      message: expect.stringMatching(
        `^${at} can't be read: Error: EACCES.*Make it a folder you can read, then build the model again.$`,
      ),
      command: inTerminal(),
    });
  });

  test("a record file that links to itself fails the build", async () => {
    const model = join(fixture.shared, ".mental/model");
    await mkdir(model, { recursive: true });
    await symlink("loop.jsonl", join(model, "loop.jsonl"));
    const end = await endOf({ model: { "action.jsonl": "" } });
    expect(end).toMatchObject({
      kind: "failed",
      message: expect.stringContaining("ELOOP"),
    });
  });

  test("a record file that is gone meanwhile isn't one", async () => {
    const model = join(fixture.shared, ".mental/model");
    await mkdir(model, { recursive: true });
    await symlink("nowhere", join(model, "gone.jsonl"));
    const end = await endOf({ model: { "action.jsonl": "" } });
    expect(end).toMatchObject({ kind: "finished", hasModel: false });
  });
});

describe("a build that fails says why", () => {
  // As mentalc said it with no `claude` on PATH, and with one that fails.
  test.each([
    "the `agent-cli` backend runs `claude`, and no executable `claude` is on PATH; install Claude Code, or pass `--llm api` with `ANTHROPIC_API_KEY`",
    "`claude` printed no result for the vocabulary task about `reports` (EOF while parsing a value at line 1 column 0); it exited with exit status: 3 and wrote to stderr: boom; check that `claude -p` runs, then build again to reuse every answer already cached",
  ])("%s", async (message) => {
    const said = `error: ${message}\n`;
    const end = await endOf({ printed: "", said, exit: 2 });
    expect(end).toEqual({ kind: "failed", message, command: null });
  });

  test("without a word", async () => {
    expect(await endOf({ printed: "", exit: 101 })).toEqual({
      kind: "failed",
      message:
        "mentalc ended with exit code 101 and didn't say why. Run it in a terminal to see more.",
      command: inTerminal(),
    });
  });

  test("with errors but no problem", async () => {
    expect(await endOf({ printed: "", exit: 1 })).toEqual({
      kind: "failed",
      message:
        "mentalc found errors in the project, but printed none. Run it in a terminal to see more.",
      command: inTerminal(),
    });
  });

  test("with half a line", async () => {
    const end = await endOf({ printed: '{"code":"move-ra', exit: 0 });
    expect(end).toEqual({
      kind: "failed",
      message: expect.stringContaining("line 1 of what it printed"),
      command: inTerminal(),
    });
  });
});

describe("a build that can't end well says why", () => {
  test("ended by a signal", async () => {
    const end = await endOf({ ending: "kill -SEGV $$" });
    expect(end).toEqual({
      kind: "failed",
      message: expect.stringContaining("was ended by SIGSEGV"),
      command: inTerminal(),
    });
  });

  test("with a text of 10,000 characters, and in part above that", async () => {
    const read = async (length: number) => {
      const said = "m".repeat(length);
      const end = await endOf({ printed: "", said, exit: 2 });
      return end.kind === "failed" ? end.message : "";
    };
    expect(await read(10_000)).toBe("m".repeat(10_000));
    expect(await read(10_001)).toBe(`${"m".repeat(10_000)}…`);
  });

  test("in a folder with a quote in its name", async () => {
    const quoted = join(fixture.root, "it's");
    await rename(fixture.shared, quoted);
    fixture.shared = quoted;
    const end = await endOf({ printed: "", exit: 7 });
    expect(end).toMatchObject({
      command: `cd '${fixture.root}/it'\\''s' && '${programs}/mentalc' build`,
    });
  });

  test("in a folder that is gone", async () => {
    fixture.shared = join(fixture.root, "gone");
    const end = await endOf({});
    expect(end).toEqual({
      kind: "failed",
      message: expect.stringContaining("which isn't a folder"),
      command: null,
    });
  });
});

test("an exit with 0 and nothing printed is a model without problems", async () => {
  expect(await endOf({ printed: "" })).toEqual({
    kind: "finished",
    code: 0,
    problems: [],
    hasModel: true,
    whyUnplaced: null,
  });
});

test("a missing mentalc is named with how to build it", async () => {
  const missing = join(programs, "mentalc");
  const app = await appWith(missing);
  await app.start(app.idOf("shared"));
  expect(await app.ends()).toEqual([
    {
      kind: "failed",
      message: `${missing}, which builds a model, can't be started: Error: spawn ${missing} ENOENT. In the folder of Mental's source, run the command below, then build the model again.`,
      command: "cargo build -p mental-mentalc",
    },
  ]);
});

test("a mentalc that isn't a program is named with how to build it", async () => {
  const { path } = await standInMentalc(programs);
  await chmod(path, 0o644);
  const app = await appWith(path);
  await app.start(app.idOf("shared"));
  expect(await app.ends()).toEqual([
    {
      kind: "failed",
      message: expect.stringContaining("EACCES"),
      command: "cargo build -p mental-mentalc",
    },
  ]);
});

test("a build may print as much as its limit, and no more", async () => {
  const printed = await readFile(recording, "utf8");
  const end = (largestBytes: number) =>
    endOf({}, { timeoutMs: REAL_SYSTEM_MS, largestBytes });
  const bytes = Buffer.byteLength(printed);
  expect((await end(bytes + 1)).kind).toBe("finished");
  expect((await end(bytes)).kind).toBe("finished");
  expect(await end(bytes - 1)).toEqual({
    kind: "failed",
    message: expect.stringContaining("mentalc wrote more than"),
    command: inTerminal(),
  });
});

test("mentalc gets the PATH that it is started with", async () => {
  const { path, runs } = await standInMentalc(programs);
  const { tell, ends } = heardBuilds();
  const found = "/usr/bin:/bin:/only/here";
  new Builds(path, tell).start({ id: "one", path: fixture.shared }, found);
  await ends();
  expect((await runs()).map((run) => run.programs)).toEqual([found]);
});

test("a build may print 20 MB if nothing else is set", async () => {
  const printing = (bytes: number) => {
    const line = (message: string) =>
      `${JSON.stringify({ code: "long", message })}\n`;
    return { printed: line("x".repeat(bytes - line("").length)) };
  };
  expect((await endOf(printing(20_000_000))).kind).toBe("finished");
  expect(await endOf(printing(20_000_001))).toMatchObject({
    message: expect.stringContaining("mentalc wrote more than 20 MB"),
  });
});

test("a build is ended after its limit, with what it started", async () => {
  const limits = { timeoutMs: 2_000, largestBytes: 1_000 };
  const { path, runs } = await standInMentalc(programs, {}, true);
  const { tell, ends } = heardBuilds();
  const builds = new Builds(path, tell, limits);
  builds.start({ id: "one", path: fixture.shared }, "/usr/bin:/bin");
  expect(await ends()).toEqual([
    {
      kind: "failed",
      message: expect.stringContaining("mentalc didn't finish within 2 s"),
      command: inTerminal(),
    },
  ]);
  await expectEnded(...(await runs()).map(({ pid }) => pid));
});

test("a build that takes 6 hours is ended, and says so", async () => {
  const { path } = await standInMentalc(programs, {}, true);
  const { tell, ends } = heardBuilds();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => void vi.useRealTimers());
  new Builds(path, tell).start(
    { id: "one", path: fixture.shared },
    "/usr/bin:/bin",
  );
  while (vi.getTimerCount() === 0) await nextTurn();
  vi.advanceTimersByTime(21_599_999);
  expect(vi.getTimerCount()).toBe(1);
  vi.advanceTimersByTime(1);
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
  expect(await ends()).toEqual([
    {
      kind: "failed",
      message: `${path} didn't finish within 6 h in ${fixture.shared}, so the app ended it. Try again; if it happens again, run it there in a terminal to see why.`,
      command: inTerminal(),
    },
  ]);
});

test("of two starts at the same moment one is refused", async () => {
  const { path, finish, runs } = await standInMentalc(programs, {}, true);
  const app = await appWith(path);
  const shared = app.idOf("shared");
  const replies = await Promise.all([app.start(shared), app.start(shared)]);
  expect(replies.map(({ ok }) => ok).sort()).toEqual([false, true]);
  await finish();
  await app.ends();
  expect(await runs()).toHaveLength(1);
});

test("two repositories are built at once", async () => {
  const { path, finish } = await standInMentalc(programs, {}, true);
  const app = await appWith(path, [fixture.shared, fixture.svcLive]);
  await app.start(app.idOf("shared"));
  await app.start(app.idOf("svc-live"));
  expect((await app.list()).map(({ path, end }) => [path, end])).toEqual([
    [fixture.shared, null],
    [fixture.svcLive, null],
  ]);
  await finish();
  await app.ends(2);
});

test("a folder linked in two workspaces has one build", async () => {
  const { path, finish } = await standInMentalc(programs, {}, true);
  const app = await appWith(path);
  const other = await app.store.create("Other");
  const again = await app.store.link(other.id, fixture.shared);
  await app.start(app.idOf("shared"));
  expect((await app.start(again.id)).ok).toBe(false);
  await finish();
  await app.ends();
  expect((await app.start(again.id)).ok).toBe(true);
  await app.ends(2);
  expect(await app.list()).toHaveLength(1);
});

test.each([
  ["unlinked", "workspace.unlink"],
  ["removed with its workspace", "workspace.remove"],
] as const)("a build ends when its repository is %s", async (_, request) => {
  const { path, runs } = await standInMentalc(programs, {}, true);
  const app = await appWith(path, [fixture.shared, fixture.svcLive]);
  const repository = app.idOf("shared");
  await app.start(repository);
  const first = await runsOf(runs, 1);
  const params = { repository, workspace: app.workspace };
  await app.handlers[request](params);
  expect(await app.list()).toEqual([
    {
      path: fixture.shared,
      startedAt: expect.any(Number),
      end: {
        kind: "failed",
        message:
          "The app ended the build, since its repository was unlinked or located somewhere else. Build the model again.",
        command: null,
      },
    },
  ]);
  await expectEnded(first.pid);
  const again = await app.store.create("Again");
  const { id } = await app.store.link(again.id, fixture.shared);
  expect((await app.start(id)).ok).toBe(true);
  const { pid } = await runsOf(runs, 2);
  expect(app.heard.map(({ end }) => end?.kind)).toEqual([
    undefined,
    "failed",
    undefined,
  ]);
  await app.handlers["workspace.unlink"]({ repository: id });
  await expectEnded(pid);
});

test("a located repository's folder says why the build was ended", async () => {
  const { path, runs } = await standInMentalc(programs, {}, true);
  const app = await appWith(path);
  const repository = app.idOf("shared");
  await app.start(repository);
  const { pid } = await runsOf(runs, 1);
  await app.handlers["workspace.locate"]({ repository });
  await expectEnded(pid);
  const ended = {
    startedAt: app.heard[0]?.startedAt,
    end: expect.objectContaining({
      kind: "failed",
      message: expect.stringContaining("located somewhere else"),
    }),
  };
  expect(app.heard.slice(1)).toEqual([
    { path: fixture.shared, ...ended },
    { path: fixture.tool, ...ended },
  ]);
  expect(await app.list()).toEqual(app.heard.slice(1));
});

test("a build is ended once if its repository is located where it was", async () => {
  const { path, runs } = await standInMentalc(programs, {}, true);
  const app = await appWith(path, [fixture.tool]);
  const repository = app.idOf("tool");
  await app.start(repository);
  await runsOf(runs, 1);
  await app.handlers["workspace.locate"]({ repository });
  expect(app.heard.map(({ end }) => end?.kind)).toEqual([undefined, "failed"]);
});

test("a build in the folder that a repository is located to stays", async () => {
  const { path, runs, finish } = await standInMentalc(programs, {}, true);
  const app = await appWith(path);
  const other = await app.store.create("Other");
  const { id } = await app.store.link(other.id, fixture.tool);
  await app.start(app.idOf("shared"));
  await app.start(id);
  await runsOf(runs, 2);
  await app.handlers["workspace.locate"]({ repository: app.idOf("shared") });
  const ends = (await app.list()).map(({ path, end }) => [path, end?.kind]);
  expect(ends).toEqual([
    [fixture.shared, "failed"],
    [fixture.tool, undefined],
  ]);
  await finish();
  await app.ends(2);
});

test("no build starts once its request was answered as too slow", async () => {
  const { path } = await standInMentalc(programs);
  const app = await appWith(path, [fixture.shared], 200);
  const disk = Promise.withResolvers<void>();
  const { store } = app;
  const use = store.withRepository.bind(store);
  const late = vi
    .spyOn(store, "withRepository")
    .mockImplementation(async (...asked) => {
      await disk.promise;
      return use(...asked);
    });
  expect(await app.start(app.idOf("shared"))).toMatchObject({
    ok: false,
    error: { category: "unavailable" },
  });
  disk.resolve();
  await vi.waitFor(() => expect(late).toHaveBeenCalledOnce(), SYSTEM_WAIT);
  await Promise.allSettled(late.mock.results.map(({ value }) => value));
  expect(await app.list()).toEqual([]);
});

/** The last run, once there are this many. */
async function runsOf(
  runs: Awaited<ReturnType<typeof standInMentalc>>["runs"],
  count: number,
) {
  return vi.waitFor(async () => {
    const found = await runs();
    expect(found).toHaveLength(count);
    return found[count - 1] as { pid: number };
  }, 10_000);
}

test.each([
  [
    "its folder, as after a failed test",
    () => rm(programs, { recursive: true }),
  ],
  [
    "the program that started it, as after a run that was ended",
    async (starter: ChildProcess) => starter.kill(),
  ],
])("a stand-in that waits ends with %s", async (_, end) => {
  const { path, runs } = await standInMentalc(programs, {}, true);
  const { starter, pid } = await startedByAnother(path, fixture.shared);
  await runsOf(runs, 1);
  await end(starter);
  await expectEnded(pid);
});

test("a run of a stand-in counts once it has said its process", async () => {
  const { runs } = await standInMentalc(programs);
  await writeFile(join(programs, "runs"), "");
  expect(await runs()).toEqual([]);
  await writeFile(
    join(programs, "runs"),
    "12|/shared|build --json|/bin\n34|/s",
  );
  expect((await runs()).map(({ pid }) => pid)).toEqual([12]);
});

test("an unlinked repository's ended build, and another's, stay", async () => {
  const { path } = await standInMentalc(programs);
  const app = await appWith(path, [fixture.shared, fixture.svcLive]);
  await app.start(app.idOf("shared"));
  await app.ends();
  const { finish } = await standInMentalc(programs, {}, true);
  await app.start(app.idOf("svc-live"));
  await app.handlers["workspace.unlink"]({ repository: app.idOf("shared") });
  expect((await app.list()).map(({ end }) => end?.kind)).toEqual([
    "finished",
    undefined,
  ]);
  await finish();
  await app.ends(2);
});

test("a repository that isn't there isn't built", async () => {
  const app = await appWith(join(programs, "mentalc"));
  await rename(fixture.shared, join(fixture.root, "moved"));
  expect(await app.start(app.idOf("shared"))).toMatchObject({
    ok: false,
    error: { category: "not-found" },
  });
  expect(await app.list()).toEqual([]);
});

test("whatever mentalc prints and however it exits, the build ends", async () => {
  const line = fc.oneof(
    fc.constantFrom('{"code":"a","message":"b"}', '{"code":"a"', ""),
    fc.string({ unit: "binary", maxLength: 20 }),
  );
  await assertOnDisk(
    fc.asyncProperty(
      fc.array(line, { maxLength: 4 }),
      fc.constantFrom(0, 1, 2, 101, 255),
      fc.string({ maxLength: 20 }),
      async (lines, exit, said) => {
        const end = await endOf({ printed: lines.join("\n"), exit, said });
        if (end.kind === "finished") {
          expect(end.code).toBe(exit);
          expect(end.problems.length).toBeGreaterThanOrEqual(exit);
        } else {
          expect(end.message).not.toBe("");
        }
      },
    ),
    { numRuns: 40 },
  );
});

/** A copy of report-jobs with the environment that uv's cache holds. */
async function reportJobs(): Promise<string> {
  const copy = join(fixture.root, "report-jobs");
  await cp(join(import.meta.dirname, "../../examples/report-jobs"), copy, {
    recursive: true,
    filter: (from) => !/\/\.(venv|mental)$/u.test(from),
  });
  execFileSync("uv", ["sync", "--locked", "--offline", "--quiet"], {
    cwd: copy,
  });
  return copy;
}

test.runIf(process.env.RUN_SLOW_TESTS)(
  "F10 builds report-jobs with the real mentalc",
  async () => {
    const copy = await reportJobs();
    vi.stubEnv("HOME", fixture.root);
    vi.stubEnv("MENTAL_HOME", join(fixture.root, "home"));
    vi.stubEnv("ANTHROPIC_API_KEY", undefined);
    vi.stubEnv("PATH", "/usr/bin:/bin");
    execFileSync(mentalcPath, ["build", "--llm", "replay=answers.jsonl"], {
      cwd: copy,
      stdio: "ignore",
    });
    const { start, ends, idOf } = await appWith(mentalcPath, [copy]);
    await start(idOf("report-jobs"));
    const [end] = await ends();
    if (end?.kind !== "finished") throw new Error(end?.message);
    expect(end).toMatchObject({ code: 0, hasModel: true, whyUnplaced: null });
    expect(end.problems.map(({ code, place }) => [code, place])).toEqual([
      ...firstFour,
      ["move-race", { path: "src/app/tasks.py", line: 72, column: 0 }],
    ]);
  },
  120_000,
);
