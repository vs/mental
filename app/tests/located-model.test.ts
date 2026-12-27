import { cp, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { type BuildRecord, BuildRecords } from "../desktop/builds/record.ts";
import { dispatch } from "../desktop/dispatch.ts";
import { type Fixture, makeFixture } from "./support/fixture.ts";
import { REAL_SYSTEM_MS } from "./support/limits.ts";
import { modelApp } from "./support/model-app.ts";
import { leaveBuild, recordsBelow } from "./support/recorded-build.ts";
import { standInMentalc } from "./support/stand-in-mentalc.ts";
import { followNothing } from "./support/told-changes.ts";

vi.mock("../desktop/files/follow.ts", { spy: true });

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

let fixture: Fixture;
let moved: string;

beforeEach(async () => {
  followNothing();
  fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
  moved = join(fixture.root, "moved");
});

const records = () => recordsBelow(fixture.root);
const build = (folder: string, outcome?: BuildRecord["outcome"]) =>
  leaveBuild(records(), folder, outcome);

/** The desktop part with `shared` linked, whose folder can be located. */
async function appWith(mentalc = "/none") {
  const folders = [fixture.shared];
  const app = await modelApp(fixture.root, folders, { mentalc });
  const { store, handlers, heard, pick } = app;
  const isAt = async (folder: string) => {
    const [workspace] = (await store.list()).found;
    expect(workspace?.repositories[0]?.path).toBe(folder);
  };
  const repository = app.idOf("shared");
  return {
    heard,
    isAt,
    /** What the app says next of the model in a folder. */
    async stateIn(folder: string) {
      const before = heard.length;
      await app.read();
      return vi.waitFor(() => {
        const next = heard.slice(before).find(({ path }) => path === folder);
        if (!next) throw new Error(`Nothing is told of ${folder}.`);
        return next.state;
      }, 10_000);
    },
    locateAt(folder: string) {
      pick(folder);
      return dispatch(handlers, "workspace.locate", { repository });
    },
    start: () => dispatch(handlers, "build.start", { repository }),
  };
}

test.each([
  ["finished", "current"],
  ["canceled", "may-be-incomplete"],
] as const)(
  "a %s build's model stays %s when its repository is located, and back",
  async (outcome, state) => {
    await build(fixture.shared, outcome);
    const { locateAt, stateIn } = await appWith();
    expect(await stateIn(fixture.shared)).toBe(state);
    await rename(fixture.shared, moved);
    expect((await locateAt(moved)).ok).toBe(true);
    expect(await stateIn(moved)).toBe(state);
    await build(moved, outcome === "finished" ? "canceled" : "finished");
    await rename(moved, fixture.shared);
    expect((await locateAt(fixture.shared)).ok).toBe(true);
    expect(await stateIn(fixture.shared)).toBe(
      outcome === "finished" ? "may-be-incomplete" : "current",
    );
  },
);

test.each(["earlier", "later"])(
  "a model in the folder located at keeps the record of its %s build",
  async (which) => {
    await cp(fixture.shared, moved, { recursive: true });
    if (which === "earlier") await build(moved);
    await setTimeout(10);
    await build(fixture.shared, "canceled");
    if (which === "later") await build(moved);
    const { locateAt, stateIn } = await appWith();
    await locateAt(moved);
    expect(await stateIn(moved)).toBe("current");
  },
);

test("a folder without a model keeps its record", async () => {
  await cp(fixture.shared, moved, { recursive: true });
  await build(moved);
  await rm(join(moved, ".mental"), { recursive: true });
  await build(fixture.shared, "canceled");
  const { locateAt, stateIn } = await appWith();
  await locateAt(moved);
  expect(await stateIn(moved)).toBe("none");
  expect((await records().read(moved))?.outcome).toBe("finished");
});

test("a folder that is still there keeps its record", async () => {
  await build(fixture.shared, "canceled");
  await cp(fixture.shared, moved, { recursive: true });
  const { locateAt } = await appWith();
  await locateAt(moved);
  for (const folder of [fixture.shared, moved]) {
    expect((await records().read(folder))?.outcome).toBe("canceled");
  }
});

test("a repository located where it was keeps its record", async () => {
  await build(fixture.shared);
  const { locateAt, stateIn } = await appWith();
  await locateAt(fixture.shared);
  expect(await stateIn(fixture.shared)).toBe("current");
});

test("a repository is located though its record can't be written", async () => {
  await build(fixture.shared, "canceled");
  await mkdir(records().fileOf(moved), { recursive: true });
  const { isAt, locateAt, stateIn } = await appWith();
  await rename(fixture.shared, moved);
  expect(await locateAt(moved)).toMatchObject({
    ok: false,
    error: {
      message: expect.stringMatching(/can't record the build in .*json/),
    },
  });
  await isAt(moved);
  expect((await records().read(fixture.shared))?.outcome).toBe("canceled");
  expect(await stateIn(moved)).toBe("built-outside");
});

test("a build that locating ends may have left a part of a model", async () => {
  const programs = join(fixture.root, "programs");
  await mkdir(programs);
  const { path, runs } = await standInMentalc(programs, {}, true);
  await build(fixture.shared);
  const { heard, locateAt, stateIn, start } = await appWith(path);
  await start();
  await vi.waitFor(async () => expect(await runs()).toHaveLength(1), 10_000);
  await rename(fixture.shared, moved);
  expect((await locateAt(moved)).ok).toBe(true);
  expect(await stateIn(moved)).toBe("may-be-incomplete");
  expect(heard.map(({ state }) => state)).not.toContain("built-outside");
  expect((await records().read(moved))?.outcome).toBe("canceled");
});

/** A held `mentalc`, and a disk that keeps records with this outcome waiting. */
async function slowDisk(outcome: BuildRecord["outcome"]) {
  const programs = join(fixture.root, "programs");
  await mkdir(programs);
  const mentalc = await standInMentalc(programs, {}, true);
  const app = await appWith(mentalc.path);
  const disk = Promise.withResolvers<void>();
  const write = BuildRecords.prototype.write;
  const spy = vi.spyOn(BuildRecords.prototype, "write");
  onTestFinished(() => spy.mockRestore());
  spy.mockImplementation(async function (this: BuildRecords, path, record) {
    if (record?.outcome === outcome) await disk.promise;
    await write.call(this, path, record);
  });
  const haveRun = (count: number) =>
    vi.waitFor(
      async () => expect(await mentalc.runs()).toHaveLength(count),
      10_000,
    );
  return { ...mentalc, ...app, haveRun, answerDisk: disk.resolve };
}

test("a build waits for the record that is on its way to its folder", async () => {
  await leaveBuild(records(), fixture.shared);
  const { locateAt, isAt, start, finish, runs, haveRun, answerDisk } =
    await slowDisk("finished");
  await cp(fixture.shared, moved, { recursive: true });
  const located = locateAt(moved);
  await vi.waitFor(() => isAt(moved), 10_000);
  await start();
  await setTimeout(500);
  await expect(runs()).rejects.toThrow("ENOENT");
  answerDisk();
  expect((await located).ok).toBe(true);
  await haveRun(1);
  await finish();
});

test.each([
  ["there and back", () => [moved, fixture.shared]],
  ["to one folder after another", () => [moved, `${moved} again`]],
])("a build that ends slowly is carried %s", async (_, foldersOf) => {
  const folders = foldersOf();
  const { locateAt, isAt, stateIn, start, finish, haveRun, answerDisk, heard } =
    await slowDisk("canceled");
  await start();
  await haveRun(1);
  const located = [];
  for (const folder of folders) {
    if (folder !== fixture.shared) {
      await cp(fixture.shared, folder, { recursive: true });
      await mkdir(join(folder, ".mental/model"), { recursive: true });
      await writeFile(join(folder, ".mental/model/a.jsonl"), "{}\n");
    }
    located.push(locateAt(folder));
    await vi.waitFor(() => isAt(folder), 10_000);
  }
  answerDisk();
  for (const { ok } of await Promise.all(located)) expect(ok).toBe(true);
  const last = folders.at(-1) as string;
  expect((await records().read(last))?.outcome).toBe("canceled");
  await finish();
  expect((await start()).ok).toBe(true);
  await vi.waitFor(
    () => expect(heard.at(-1)).toMatchObject({ path: last, state: "current" }),
    10_000,
  );
  expect(await stateIn(last)).toBe("current");
});
