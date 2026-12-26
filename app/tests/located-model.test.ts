import { cp, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { inputsOf } from "../desktop/builds/inputs.ts";
import { type BuildRecord, BuildRecords } from "../desktop/builds/record.ts";
import { dispatch } from "../desktop/dispatch.ts";
import { desktopHandlers } from "../desktop/handlers.ts";
import type { Model } from "../host/contract.ts";
import { type Fixture, makeFixture } from "./support/fixture.ts";
import { untilSo } from "./support/heard-events.ts";
import { REAL_SYSTEM_MS } from "./support/limits.ts";
import { linkFolders } from "./support/linked-folders.ts";
import { standInMentalc } from "./support/stand-in-mentalc.ts";
import { standInWindows } from "./support/stand-in-windows.ts";
import { followNothing } from "./support/told-changes.ts";

vi.mock("../desktop/files/watch.ts", { spy: true });

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

let fixture: Fixture;
let moved: string;

beforeEach(async () => {
  followNothing();
  fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
  moved = join(fixture.root, "moved");
});

const records = () => new BuildRecords(join(fixture.root, "data"));

/** Leaves a model, and the record of the build of the app that made it. */
async function build(
  folder: string,
  outcome: BuildRecord["outcome"] = "finished",
): Promise<void> {
  const model = join(folder, ".mental/model");
  await mkdir(model, { recursive: true });
  const startedAt = Date.now();
  await writeFile(join(model, "action.jsonl"), "{}\n");
  const { signal } = new AbortController();
  await records().write(folder, {
    format: 1,
    startedAt,
    endedAt: Date.now(),
    outcome,
    inputs: await inputsOf(folder, signal),
  });
}

/** The desktop part with `shared` linked, whose folder can be located. */
async function appWith(mentalc = "/none") {
  const { store, workspace, idOf } = await linkFolders(fixture.root, [
    fixture.shared,
  ]);
  const repository = idOf("shared");
  const states = new Map<string, Model["state"]>();
  const heard: Model["state"][] = [];
  const { look, until } = untilSo();
  let picked = "";
  const { handlers, stop } = desktopHandlers(
    store,
    standInWindows({
      send: (event, payload) => {
        if (event !== "model.changed") return;
        const { path, state } = payload as Model;
        states.set(path, state);
        heard.push(state);
        look();
      },
      pickFolder: async () => picked,
    }),
    { mentalc },
  );
  onTestFinished(stop);
  return {
    store,
    heard,
    /** What the app says next of the model in a folder. */
    async stateIn(path: string) {
      states.delete(path);
      await handlers["model.read"]({ workspace });
      await until(() => states.has(path));
      return states.get(path);
    },
    locateAt(folder: string) {
      picked = folder;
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
  const { store, locateAt, stateIn } = await appWith();
  await rename(fixture.shared, moved);
  expect(await locateAt(moved)).toMatchObject({
    ok: false,
    error: {
      message: expect.stringMatching(/can't record the build in .*json/),
    },
  });
  const [workspace] = (await store.list()).found;
  expect(workspace?.repositories[0]?.path).toBe(moved);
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
  expect(heard).not.toContain("built-outside");
  expect((await records().read(moved))?.outcome).toBe("canceled");
});
