import { chmod, mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { ModelMarks } from "../desktop/builds/marks.ts";
import { BuildRecords } from "../desktop/builds/record.ts";
import { Failure } from "../desktop/failure.ts";
import { type Fixture, makeFixture } from "./support/fixture.ts";
import { REAL_SYSTEM_MS, SYSTEM_WAIT } from "./support/limits.ts";
import { heardModels, modelApp } from "./support/model-app.ts";
import { makeWorkspace } from "./support/python-workspace.ts";
import { leaveBuild, recordsBelow } from "./support/recorded-build.ts";
import { followNothing, tellChange } from "./support/told-changes.ts";

vi.mock("../desktop/files/follow.ts", { spy: true });

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

let fixture: Fixture;

beforeEach(async () => {
  followNothing();
  fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
});

/** The pause between two reads where only its order matters. */
const PAUSE_MS = 200;

/** Marks whose records are answered once `answer` is called. */
function marksOf(
  own: Partial<ConstructorParameters<typeof ModelMarks>[0]> = {},
) {
  const records = new BuildRecords(join(fixture.root, "data"));
  const waiting: (() => void)[] = [];
  const read = vi.spyOn(records, "read").mockImplementation(async () => {
    await new Promise<void>((resolve) => waiting.push(resolve));
    return null;
  });
  const { heard, tell, models } = heardModels();
  const marks = new ModelMarks({
    records,
    isBuilding: () => false,
    tell,
    limitMs: 60_000,
    betweenReadsMs: PAUSE_MS,
    ...own,
  });
  onTestFinished(() => marks.stop());
  const answer = async (count: number) => {
    await vi.waitFor(() => expect(waiting).toHaveLength(count), 10_000);
    waiting.at(-1)?.();
  };
  return { marks, read, answer, heard, models };
}

/** A model with a record in `shared`, as a build in a terminal leaves it. */
async function buildInTerminal(): Promise<void> {
  const model = join(fixture.shared, ".mental/model");
  await mkdir(model, { recursive: true });
  await writeFile(join(model, "action.jsonl"), "{}\n");
}

test("a model is read once at a time, and once more for what came meanwhile", async () => {
  const { marks, read, answer, models, heard } = marksOf();
  marks.changed(fixture.tool, [""]);
  marks.read(fixture.shared);
  for (let each = 0; each < 5; each += 1) marks.read(fixture.shared);
  await answer(1);
  expect(read).toHaveBeenCalledOnce();
  await models(1);
  await answer(2);
  await models(2);
  marks.read(fixture.shared);
  await answer(3);
  await models(3);
  expect(read).toHaveBeenCalledTimes(3);
  expect(heard).toEqual(Array(3).fill({ path: fixture.shared, state: "none" }));
});

/** How long after the first read and `meanwhile` the app starts the second. */
async function pauseAfter(meanwhile: (marks: ModelMarks) => void) {
  const { marks, answer, models } = marksOf({
    betweenReadsMs: undefined,
  });
  marks.read(fixture.shared);
  meanwhile(marks);
  await answer(1);
  await models(1);
  const readAt = performance.now();
  await answer(2);
  return performance.now() - readAt;
}

test("a change during a read starts one more, a second after it", async () => {
  const pauseMs = await pauseAfter((marks) => {
    marks.changed(fixture.shared, ["src"]);
  });
  expect(pauseMs).toBeGreaterThan(900);
});

test("changes during a read start only one more", async () => {
  const { marks, read, answer, models } = marksOf();
  marks.read(fixture.shared);
  marks.changed(fixture.shared, ["src"]);
  marks.changed(fixture.shared, [""]);
  await answer(1);
  await answer(2);
  await models(2);
  await setTimeout(1.5 * PAUSE_MS);
  expect(read).toHaveBeenCalledTimes(2);
});

test("a change during the first read starts another", async () => {
  const { marks, answer, models } = marksOf();
  marks.read(fixture.shared);
  marks.changed(fixture.shared, ["src/shared/client.py"]);
  await answer(1);
  await answer(2);
  await models(2);
});

test("a read that is asked for doesn't wait as one for a change does", async () => {
  const pauseMs = await pauseAfter((marks) => {
    marks.read(fixture.shared);
    marks.changed(fixture.shared, [""]);
  });
  expect(pauseMs).toBeLessThan(700);
});

test("a read that is asked for takes the place of one that waits", async () => {
  const { marks, read, answer, models } = marksOf();
  marks.read(fixture.shared);
  await answer(1);
  await models(1);
  marks.changed(fixture.shared, [""]);
  marks.read(fixture.shared);
  await setTimeout(1.5 * PAUSE_MS);
  expect(read).toHaveBeenCalledTimes(2);
});

test("a model that is being built isn't read", async () => {
  let built: string | undefined = fixture.shared;
  const { marks, read, answer, heard, models } = marksOf({
    isBuilding: (path) => path === built,
  });
  marks.read(fixture.shared);
  marks.read(fixture.tool);
  await answer(1);
  await models(1);
  expect(read).toHaveBeenCalledOnce();
  built = undefined;
  marks.read(fixture.shared);
  await answer(2);
  await models(2);
  expect(heard.map(({ path }) => path)).toEqual([fixture.tool, fixture.shared]);
});

test("a disk that is slow is told of, and its answer once it comes", async () => {
  const { marks, answer, heard, models } = marksOf({ limitMs: 50 });
  marks.read(fixture.shared);
  const { shared: path } = fixture;
  const message = expect.stringContaining("0.05 s");
  const slow = { path, state: "unreadable", message };
  expect(await models(1)).toEqual([slow]);
  await answer(1);
  expect(await models(2)).toEqual([slow, { path, state: "none" }]);
  marks.read(path);
  marks.read(path);
  expect(heard).toHaveLength(2);
});

test("a page that is loaded again hears that the disk is slow", async () => {
  const { marks, models } = marksOf({ limitMs: 50 });
  marks.read(fixture.shared);
  await models(1);
  marks.read(fixture.shared);
  const [first, second] = await models(2);
  expect(second).toEqual(first);
});

test("nothing more is told once the app stops", async () => {
  const { marks, read, heard } = marksOf();
  read.mockImplementationOnce(async () => {
    marks.stop();
    marks.read(fixture.shared);
    marks.changed(fixture.shared, [""]);
    throw new Failure({ category: "unavailable", message: "It broke." });
  });
  marks.read(fixture.shared);
  await vi.waitFor(() => expect(read).toHaveBeenCalledOnce(), SYSTEM_WAIT);
  await setTimeout(1.5 * PAUSE_MS);
  expect(read).toHaveBeenCalledOnce();
  expect(heard).toEqual([]);
});

const appWith = (folders: string[]) =>
  modelApp(fixture.root, folders, { betweenReadsMs: PAUSE_MS });

test("the Python repositories that are there are read", async () => {
  const folders = [fixture.shared, fixture.tool, fixture.svcLive];
  const { read, models, heard } = await appWith(folders);
  await rename(fixture.svcLive, join(fixture.root, "moved"));
  await read();
  await read();
  await models(1);
  expect(new Set(heard.map(({ path }) => path))).toEqual(
    new Set([fixture.shared]),
  );
});

describe("a model that was built in a terminal", () => {
  const outside = () => ({
    state: "built-outside",
    path: fixture.shared,
    builtAt: expect.any(Number),
  });

  test("before the app started has its own date", async () => {
    const before = Math.floor(Date.now()) - 2;
    await buildInTerminal();
    const { read, models } = await appWith([fixture.shared]);
    await read();
    const [model] = await models(1);
    expect(model).toEqual(outside());
    if (model?.state !== "built-outside") throw new Error("Not built.");
    expect(model.builtAt).toBeGreaterThanOrEqual(before);
    expect(model.builtAt).toBeLessThanOrEqual(Date.now() + 2);
  });

  test("while the app is open is seen as its window is chosen", async () => {
    const { read, follow, models } = await appWith([fixture.shared]);
    await follow();
    await read();
    expect(await models(1)).toEqual([{ state: "none", path: fixture.shared }]);
    await buildInTerminal();
    tellChange(fixture.shared, "");
    expect((await models(2))[1]).toEqual(outside());
  });
});

test("a model that can't be read says so until it can", async () => {
  await buildInTerminal();
  const model = join(fixture.shared, ".mental/model");
  await chmod(model, 0);
  onTestFinished(() => chmod(model, 0o755));
  const { read, models } = await appWith([fixture.shared]);
  await read();
  expect(await models(1)).toEqual([
    {
      state: "unreadable",
      path: fixture.shared,
      message: expect.stringMatching(/ can't be read: .*you can read, then/),
    },
  ]);
  await chmod(model, 0o755);
  await read();
  expect((await models(2))[1]?.state).toBe("built-outside");
});

/** Models that are up to date, each read once. */
async function currentIn(folders: string[]) {
  for (const folder of folders) {
    await leaveBuild(recordsBelow(fixture.root), folder);
  }
  const app = await appWith(folders);
  await app.follow();
  await app.read();
  const heard = await app.models(folders.length);
  expect(heard.map(({ state }) => state)).toEqual(folders.map(() => "current"));
  return app;
}

test("changes start a read once in each pause, and one after the last", async () => {
  const { heard } = await currentIn([fixture.svcLive]);
  const main = join(fixture.svcLive, "main.py");
  const start = performance.now();
  for (let each = 0; each < 25; each += 1) {
    if (each === 24) await writeFile(main, "changed = True\n");
    tellChange(fixture.svcLive, "main.py");
    await setTimeout(20);
  }
  expect(heard.length).toBeGreaterThanOrEqual(2);
  await vi.waitFor(
    () => expect(heard.at(-1)?.state).toBe("out-of-date"),
    10_000,
  );
  const pauses = (performance.now() - start) / PAUSE_MS;
  expect(heard.length).toBeLessThanOrEqual(2 + pauses);
});

describe("a change that is told of", () => {
  test("starts no read if it can't alter the inputs", async () => {
    const { heard, models } = await currentIn([fixture.svcLive]);
    for (const path of ["notes.txt", ".cache/x.py", "log/today.log"]) {
      tellChange(fixture.svcLive, path);
    }
    await setTimeout(1.5 * PAUSE_MS);
    expect(heard).toHaveLength(1);
    tellChange(fixture.svcLive, "main.py");
    await models(2);
  });

  test("in a library that is installed in place alters who uses it", async () => {
    const { heard, models } = await currentIn([
      fixture.svcLive,
      fixture.shared,
    ]);
    const name = "src/shared/client.py";
    await writeFile(join(fixture.shared, name), "changed = True\n");
    tellChange(fixture.shared, name);
    await models(4);
    expect(
      new Set(heard.slice(2).map(({ path, state }) => `${path} ${state}`)),
    ).toEqual(
      new Set(
        [fixture.svcLive, fixture.shared].map((path) => `${path} out-of-date`),
      ),
    );
  });

  test("starts no read of a model that no input puts out of date", async () => {
    await buildInTerminal();
    const { read, follow, heard, models } = await appWith([fixture.shared]);
    await follow();
    await read();
    await models(1);
    tellChange(fixture.shared, "src/shared/client.py");
    await setTimeout(1.5 * PAUSE_MS);
    expect(heard).toHaveLength(1);
  });
});

test("a change in a workspace's root in place alters a member", async () => {
  const { root, member, installRoot } = await makeWorkspace(fixture.root);
  await installRoot();
  const { heard, models } = await currentIn([root, member]);
  await writeFile(join(root, "root.py"), "changed = True\n");
  tellChange(root, "root.py");
  await models(4);
  const last = heard.findLast(({ path }) => path === member);
  expect(last?.state).toBe("out-of-date");
});

describe("by its name alone, a change", () => {
  test("starts a read if a folder with a dot in its name is moved in", async () => {
    const { models } = await currentIn([fixture.svcLive]);
    const kept = join(fixture.root, "v1.2");
    await mkdir(kept);
    await writeFile(join(kept, "old.py"), "");
    await rename(kept, join(fixture.svcLive, "v1.2"));
    tellChange(fixture.svcLive, "v1.2");
    expect((await models(2))[1]).toMatchObject({ state: "out-of-date" });
  });

  test("starts no read by a log that is written all the time", async () => {
    const { heard } = await currentIn([fixture.svcLive]);
    for (let written = 0; written < 15; written++) {
      tellChange(fixture.svcLive, "server.log");
      await setTimeout(PAUSE_MS / 10);
    }
    expect(heard).toHaveLength(1);
  });
});
