import * as fs from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { WorkspaceStore } from "../desktop/workspaces.ts";
import { type Fixture, makeFixture } from "./support/fixture.ts";
import { REAL_SYSTEM_MS, SYSTEM_WAIT } from "./support/limits.ts";
import { silentFolders } from "./support/silent-folders.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

vi.mock("node:fs/promises", { spy: true });

const PATIENT_MS = 60_000;
const BRIEF_MS = 200;

let silent: Awaited<ReturnType<typeof silentFolders>>;

let fixture: Fixture;

beforeEach(async () => {
  silent = await silentFolders();
  fixture = await makeFixture();
});

afterEach(() => fixture.remove());

const storeOf = (folderLimitMs: number) =>
  new WorkspaceStore(join(fixture.root, "data"), folderLimitMs);

/** Makes a folder leave every question open until the volume answers. */
function silence(folder: string): { asked(): number; answer(): void } {
  const volume = Promise.withResolvers<string>();
  const questions = vi.fn(() => volume.promise);
  silent.set(folder, questions);
  return {
    asked: () => questions.mock.calls.length,
    answer: () => volume.resolve(folder),
  };
}

async function linkedStore(folderLimitMs: number) {
  const store = storeOf(folderLimitMs);
  const { id } = await store.create("One");
  const shared = await store.link(id, fixture.shared);
  const live = await store.link(id, fixture.svcLive);
  return { store, id, shared, live };
}

test("a folder that doesn't answer holds up no other repository or change", async () => {
  const { store, id, shared, live } = await linkedStore(PATIENT_MS);
  const volume = silence(shared.path);
  const waiting = store.withRepository(shared.id, ({ path }) => path);
  await expect.poll(volume.asked, SYSTEM_WAIT).toBe(1);

  const used = await store.withRepository(live.id, (found) => found);
  expect(used).toMatchObject(live);
  expect((await store.trust(live.id, live.path)).trusted).toBe(true);
  const two = await store.create("Two");
  const base = await store.link(two.id, fixture.base);
  await store.rename(two.id, "Tools");
  await store.locate(base.id, fixture.tool);
  await store.open(id);
  await store.remove(two.id);

  volume.answer();
  expect(await waiting).toBe(shared.path);
});

test("a folder that doesn't answer is listed as missing, with the reason", async () => {
  const { store, id, shared, live } = await linkedStore(BRIEF_MS);
  const volume = silence(shared.path);
  const reason = {
    category: "unavailable",
    message: `The folder ${shared.path} didn't answer within 0.2 s. Connect its network volume or disk again, or eject it, then try again.`,
  };
  const unanswered = {
    found: [
      {
        id,
        name: "One",
        repositories: [{ ...shared, languages: [], state: "missing" }, live],
      },
    ],
    open: null,
    problems: [reason],
  };
  const lists = await Promise.all([store.list(), store.list()]);
  expect([...lists, await store.list()]).toEqual(Array(3).fill(unanswered));
  const asked = store.withRepository(shared.id, () => "used");
  await expect(asked).rejects.toMatchObject(reason);
  expect(volume.asked()).toBe(1);

  volume.answer();
  await expect
    .poll(() => store.list(), SYSTEM_WAIT)
    .toMatchObject({ problems: [] });
  const used = await store.withRepository(shared.id, (found) => found);
  expect(used).toMatchObject(shared);
});

test("a folder known not to answer is refused without another wait", async () => {
  const limitMs = 500;
  const { store, shared } = await linkedStore(limitMs);
  silence(shared.path);
  const use = () => store.withRepository(shared.id, () => "used");
  await expect(use()).rejects.toThrow("didn't answer within 0.5 s");
  const another = use().catch(() => "refused");
  const wait = pause(limitMs, "waited");
  expect(await Promise.race([another, wait])).toBe("refused");
});

test("trust given while a folder is asked is what its use gets", async () => {
  const { store, shared } = await linkedStore(PATIENT_MS);
  const volume = silence(shared.path);
  const used = store.withRepository(shared.id, ({ trusted }) => trusted);
  await expect.poll(volume.asked, SYSTEM_WAIT).toBe(1);
  const trusting = store.trust(shared.id, shared.path);
  volume.answer();
  expect(await used).toBe(true);
  await trusting;
});

test("a change is described though a folder of its workspace doesn't answer", async () => {
  const { store, id, shared, live } = await linkedStore(BRIEF_MS);
  silence(shared.path);
  expect(await store.rename(id, "Work")).toEqual({
    id,
    name: "Work",
    repositories: [{ ...shared, languages: [], state: "missing" }, live],
  });
});

test("a picked folder that doesn't answer is refused, and changes nothing", async () => {
  const { store, id, shared, live } = await linkedStore(BRIEF_MS);
  const volume = silence(fixture.base);
  const refusal = {
    category: "unavailable",
    message: expect.stringContaining(fixture.base),
  };
  await expect(store.link(id, fixture.base)).rejects.toMatchObject(refusal);
  const located = store.locate(shared.id, fixture.base);
  await expect(located).rejects.toMatchObject(refusal);
  volume.answer();
  const { found } = await store.list();
  expect(found[0]?.repositories).toEqual([shared, live]);
});

test("a folder linked slowly is kept with what changed meanwhile", async () => {
  const { store, id, shared, live } = await linkedStore(PATIENT_MS);
  const volume = silence(fixture.base);
  const slow = store.link(id, fixture.base);
  await expect.poll(volume.asked, SYSTEM_WAIT).toBe(1);
  const quick = await store.link(id, fixture.tool);
  await store.unlink(live.id);
  volume.answer();
  const linked = await slow;
  const { found } = await store.list();
  expect(found[0]?.repositories).toEqual([shared, quick, linked]);
});

test("one folder linked twice at the same time is linked once", async () => {
  const store = storeOf(PATIENT_MS);
  const { id } = await store.create("One");
  const links = await Promise.allSettled([
    store.link(id, fixture.shared),
    store.link(id, fixture.shared),
  ]);
  expect(links.map(({ status }) => status).sort()).toEqual([
    "fulfilled",
    "rejected",
  ]);
  expect((await store.list()).found[0]?.repositories).toHaveLength(1);
});

test("a folder unlinked or located while it is asked is not used", async () => {
  const { store, shared, live } = await linkedStore(PATIENT_MS);
  const use = vi.fn();
  const volumes = [silence(shared.path), silence(live.path)];
  const asked = [shared, live].map(({ id }) =>
    store.withRepository(id, use).catch((error: unknown) => error),
  );
  for (const volume of volumes)
    await expect.poll(volume.asked, SYSTEM_WAIT).toBe(1);
  await store.unlink(shared.id);
  const moved = join(fixture.root, "moved");
  await fs.rename(fixture.base, moved);
  await store.locate(live.id, moved);
  for (const volume of volumes) volume.answer();
  expect(await Promise.all(asked)).toEqual([
    expect.objectContaining({ category: "not-found" }),
    expect.objectContaining({
      category: "not-found",
      message: `The repository was located at ${moved} meanwhile, so nothing was done for ${live.path}. Check that this is the folder you mean, then try again.`,
    }),
  ]);
  expect(use).not.toHaveBeenCalled();
});
