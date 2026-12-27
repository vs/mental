import { execFileSync } from "node:child_process";
import { closeSync, constants, openSync } from "node:fs";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import {
  afterEach,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { WorkspaceStore } from "../desktop/workspaces.ts";
import type { Repository } from "../host/contract.ts";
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

async function filledStore(folderLimitMs: number) {
  const store = storeOf(folderLimitMs);
  const { id } = await store.create("One");
  const shared = await store.add(id, fixture.shared);
  const live = await store.add(id, fixture.svcLive);
  return { store, id, shared, live };
}

test("a folder that doesn't answer holds up no other repository or change", async () => {
  const { store, id, shared, live } = await filledStore(PATIENT_MS);
  const volume = silence(shared.path);
  const waiting = store.withRepository(shared.id, ({ path }) => path);
  await expect.poll(volume.asked, SYSTEM_WAIT).toBe(1);

  const used = await store.withRepository(live.id, (found) => found);
  expect(used).toMatchObject(live);
  expect((await store.trust(live.id, live.path)).trusted).toBe(true);
  const two = await store.create("Two");
  const base = await store.add(two.id, fixture.base);
  await store.rename(two.id, "Tools");
  await store.locate(base.id, fixture.tool);
  await store.open(id);
  await store.remove(two.id);

  volume.answer();
  expect(await waiting).toBe(shared.path);
});

test("a folder that doesn't answer is listed as missing, with the reason", async () => {
  const { store, id, shared, live } = await filledStore(BRIEF_MS);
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

const missing = (folder: Repository, shownPath: string): Repository => ({
  ...folder,
  shownPath,
  languages: [],
  state: "missing",
});

function homeAt(home: string): void {
  vi.stubEnv("HOME", home);
  onTestFinished(() => void vi.unstubAllEnvs());
}

/** What the first list after a start gives, or that it took too long. */
async function firstList(limitMs: number) {
  const late = pause(SYSTEM_WAIT.timeout, "late", { ref: false });
  return Promise.race([storeOf(limitMs).list(), late]);
}

test("a home folder that doesn't answer holds up no list", async () => {
  const { shared, live } = await filledStore(PATIENT_MS);
  homeAt(fixture.root);
  silence(fixture.root);
  expect(await firstList(BRIEF_MS)).toMatchObject({
    found: [
      {
        repositories: [
          { ...shared, shownPath: "~/shared" },
          { ...live, shownPath: "~/svc-live" },
        ],
      },
    ],
    problems: [],
  });
  silence(shared.path);
  expect(await firstList(BRIEF_MS)).toMatchObject({
    found: [
      {
        repositories: [
          missing(shared, "~/shared"),
          { ...live, shownPath: "~/svc-live" },
        ],
      },
    ],
    problems: [{ category: "unavailable" }],
  });
});

/**
 * Makes each folder hold one of Node's threads, as on a volume that is gone,
 * until the function that is returned lets them go.
 */
function holdThreads(folders: string[]): () => Promise<void> {
  const pipe = join(fixture.root, "pipe");
  execFileSync("mkfifo", [pipe], { timeout: 10_000 });
  const held: Promise<void>[] = [];
  for (const folder of folders) {
    silent.set(folder, async () => {
      const opened = fs.open(pipe).then((reader) => reader.close());
      held.push(opened);
      await opened;
      return folder;
    });
  }
  return async () => {
    // Opened to read and write, a pipe waits for nobody, and lets readers go.
    const writer = openSync(pipe, constants.O_RDWR);
    await Promise.all(held);
    closeSync(writer);
  };
}

test("folders that hold all of Node's threads are listed as missing", async () => {
  const { store, id, shared, live } = await filledStore(PATIENT_MS);
  const base = await store.add(id, fixture.base);
  const tool = await store.add(id, fixture.tool);
  homeAt(fixture.root);
  const all = [shared, live, base, tool];
  const letGo = holdThreads(all.map(({ path }) => path));
  const listed = await firstList(BRIEF_MS).finally(letGo);
  const repositories = all.map((each) =>
    missing(each, `~${each.path.slice(fixture.root.length)}`),
  );
  expect(listed).toMatchObject({ found: [{ repositories }] });
});

test("a folder known not to answer is refused without another wait", async () => {
  const limitMs = 500;
  const { store, shared } = await filledStore(limitMs);
  silence(shared.path);
  const use = () => store.withRepository(shared.id, () => "used");
  await expect(use()).rejects.toThrow("didn't answer within 0.5 s");
  const another = use().catch(() => "refused");
  const wait = pause(limitMs, "waited");
  expect(await Promise.race([another, wait])).toBe("refused");
});

test("trust given while a folder is asked is what its use gets", async () => {
  const { store, shared } = await filledStore(PATIENT_MS);
  const volume = silence(shared.path);
  const used = store.withRepository(shared.id, ({ trusted }) => trusted);
  await expect.poll(volume.asked, SYSTEM_WAIT).toBe(1);
  const trusting = store.trust(shared.id, shared.path);
  volume.answer();
  expect(await used).toBe(true);
  await trusting;
});

test("a change is described though a folder of its workspace doesn't answer", async () => {
  const { store, id, shared, live } = await filledStore(BRIEF_MS);
  silence(shared.path);
  expect(await store.rename(id, "Work")).toEqual({
    id,
    name: "Work",
    repositories: [{ ...shared, languages: [], state: "missing" }, live],
  });
});

test("a picked folder that doesn't answer is refused, and changes nothing", async () => {
  const { store, id, shared, live } = await filledStore(BRIEF_MS);
  const volume = silence(fixture.base);
  const refusal = {
    category: "unavailable",
    message: expect.stringContaining(fixture.base),
  };
  await expect(store.add(id, fixture.base)).rejects.toMatchObject(refusal);
  const located = store.locate(shared.id, fixture.base);
  await expect(located).rejects.toMatchObject(refusal);
  volume.answer();
  const { found } = await store.list();
  expect(found[0]?.repositories).toEqual([shared, live]);
});

test("a folder added slowly is kept with what changed meanwhile", async () => {
  const { store, id, shared, live } = await filledStore(PATIENT_MS);
  const volume = silence(fixture.base);
  const slow = store.add(id, fixture.base);
  await expect.poll(volume.asked, SYSTEM_WAIT).toBe(1);
  const quick = await store.add(id, fixture.tool);
  await store.drop(live.id);
  volume.answer();
  const added = await slow;
  const { found } = await store.list();
  expect(found[0]?.repositories).toEqual([shared, quick, added]);
});

/** Makes a folder tell nobody which one it is until the volume answers. */
async function hideIdentity(folder: string) {
  const disk = await vi.importActual<typeof fs>("node:fs/promises");
  const volume = Promise.withResolvers<void>();
  const questions = vi.fn(() => volume.promise);
  vi.mocked(fs.stat).mockImplementation((async (path, options) => {
    if (path === `${folder}/`) await questions();
    return disk.stat(path, options);
  }) as typeof fs.stat);
  onTestFinished(() => {
    volume.resolve();
    vi.mocked(fs.stat).mockReset();
  });
  return {
    asked: () => questions.mock.calls.length,
    answer: () => volume.resolve(),
  };
}

const orLate = <T>(work: Promise<T>) =>
  Promise.race([work, pause(SYSTEM_WAIT.timeout, "late", { ref: false })]);

test("a shown folder is added though one of the workspace doesn't answer", async () => {
  const { store, shared, live } = await filledStore(BRIEF_MS);
  await hideIdentity(shared.path);
  const adding = store.addShown(live.id, fixture.base);
  expect(await orLate(adding)).toMatchObject({ path: fixture.base });
});

test("a shown folder that stops answering is refused", async () => {
  const { store, live } = await filledStore(BRIEF_MS);
  await hideIdentity(fixture.base);
  const adding = store.addShown(live.id, fixture.base);
  await expect(orLate(adding)).rejects.toMatchObject({
    category: "unavailable",
    message: expect.stringContaining(`${fixture.base} didn't answer within`),
  });
});

test("another change passes while a shown folder is compared", async () => {
  const { store, id, shared, live } = await filledStore(PATIENT_MS);
  const volume = await hideIdentity(shared.path);
  const adding = store.addShown(live.id, fixture.base);
  await expect.poll(volume.asked, SYSTEM_WAIT).toBe(1);
  expect(await orLate(store.open(id))).toBeUndefined();
  volume.answer();
  expect(await adding).toMatchObject({ path: fixture.base });
});

test("one folder added twice at the same time is added once", async () => {
  const store = storeOf(PATIENT_MS);
  const { id } = await store.create("One");
  const additions = await Promise.allSettled([
    store.add(id, fixture.shared),
    store.add(id, fixture.shared),
  ]);
  expect(additions.map(({ status }) => status).sort()).toEqual([
    "fulfilled",
    "rejected",
  ]);
  expect((await store.list()).found[0]?.repositories).toHaveLength(1);
});

test("a folder removed or located while it is asked is not used", async () => {
  const { store, shared, live } = await filledStore(PATIENT_MS);
  const use = vi.fn();
  const volumes = [silence(shared.path), silence(live.path)];
  const asked = [shared, live].map(({ id }) =>
    store.withRepository(id, use).catch((error: unknown) => error),
  );
  for (const volume of volumes)
    await expect.poll(volume.asked, SYSTEM_WAIT).toBe(1);
  await store.drop(shared.id);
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
