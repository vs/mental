import {
  mkdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import * as fc from "fast-check";
import { beforeEach, expect, test, vi } from "vitest";
import { git } from "./support/git.ts";
import { REAL_SYSTEM_MS } from "./support/limits.ts";
import { makeWork, type Opened, type Work } from "./support/work-folder.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

let work: Work;
let app: Opened;

beforeEach(async () => {
  work = await makeWork();
  app = await work.opened(work.fixture.svcLive);
});

/** What the page sends for the entry of `shared`, but for these. */
const add = (more: object = {}) =>
  app.ask("workspace.addLibrary", {
    repository: app.repository,
    library: "shared",
    path: work.fixture.shared,
    ...more,
  });

const added = async () =>
  (await app.store.list()).found.map(({ name, repositories }) => [
    name,
    ...repositories.map(({ path }) => path),
  ]);

const refusal = (category: string, message: string) => ({
  ok: false,
  error: { category, message: expect.stringContaining(message) },
});

/** Has the environment say that `shared` is used from this folder. */
async function useFrom(folder: string): Promise<void> {
  const record = join(
    work.fixture.svcLive,
    ".venv/lib/python3.13/site-packages/shared-1.0.0.dist-info/direct_url.json",
  );
  const url = pathToFileURL(folder).href;
  await writeFile(
    record,
    JSON.stringify({ url, dir_info: { editable: true } }),
  );
}

/** Makes a folder that is a Git repository. */
async function repositoryAt(folder: string): Promise<string> {
  await mkdir(folder, { recursive: true });
  git(folder, ["init", "--quiet"]);
  return folder;
}

test("the folder of a library is added, untrusted, and its source opens", async () => {
  const { shared, svcLive } = work.fixture;
  await repositoryAt(shared);
  const reply = await add();
  expect(reply).toMatchObject({
    ok: true,
    value: { name: "shared", path: shared, state: "present", trusted: false },
  });
  expect(await added()).toEqual([["Work", svcLive, shared]]);
  expect(app.sent).toEqual([
    { event: "workspace.changed", payload: { dropped: [], located: [] } },
  ]);
  const { id: repository } = (reply as { value: { id: string } }).value;
  const path = "src/shared/client.py";
  expect(await app.ask("files.read", { repository, path })).toMatchObject({
    value: { kind: "text" },
  });
});

test("a crate used by its path is added in the same way, and nothing runs in it", async () => {
  const { base, root, tool } = work.fixture;
  vi.stubEnv("CARGO_HOME", join(root, "cargo-home"));
  await repositoryAt(base);
  const { id: repository } = await app.store.add(app.workspace, tool);
  const crate = { repository, library: "base", path: base };
  expect(await add(crate)).toEqual(
    refusal("validation", `base isn't used from ${base} now`),
  );
  await app.store.trust(repository, tool);
  const reply = await add(crate);
  expect(reply).toMatchObject({ value: { path: base, trusted: false } });
  const { id } = (reply as { value: { id: string } }).value;
  expect(await app.ask("libraries.list", { repository: id })).toMatchObject({
    value: { found: [], problems: [{ asksTrust: true }] },
  });
});

test("a folder inside a repository or a worktree is added as it was shown", async () => {
  const { root } = work.fixture;
  const around = await repositoryAt(join(root, "code/around"));
  const part = join(around, "libs/part");
  await mkdir(part, { recursive: true });
  await useFrom(part);
  expect(await add({ path: part })).toMatchObject({ value: { path: part } });
  git(around, ["commit", "--quiet", "--allow-empty", "-m", "First"]);
  const worktree = join(root, "code/worktree");
  git(around, ["worktree", "add", "--quiet", worktree]);
  await useFrom(worktree);
  expect(await add({ path: worktree })).toMatchObject({
    value: { path: worktree },
  });
});

test("only the real path of a folder behind a symbolic link is added", async () => {
  const { root, shared } = work.fixture;
  await repositoryAt(shared);
  const link = join(root, "link");
  await symlink(shared, link);
  await useFrom(link);
  expect(await add({ path: link })).toEqual(
    refusal("validation", `shared isn't used from ${link} now`),
  );
  expect(await add()).toMatchObject({ value: { path: shared } });
});

test("a folder replaced by a symbolic link while it is added is refused", async () => {
  const { root, shared, svcLive } = work.fixture;
  const moved = join(root, "moved");
  await rename(shared, moved);
  await symlink(moved, shared);
  await expect(app.store.addShown(app.repository, shared)).rejects.toThrow(
    `${shared} leads to ${moved} now`,
  );
  expect(await added()).toEqual([["Work", svcLive]]);
});

type Refused = [
  what: string,
  arrange: () => Promise<object>,
  category: string,
  message: string,
];

test.each<Refused>([
  [
    "a library whose folder changed since",
    async () => {
      await useFrom(await repositoryAt(join(work.folder, "new")));
      return {};
    },
    "validation",
    "shared isn't used from",
  ],
  [
    "another library's folder",
    async () => ({ library: "alib" }),
    "validation",
    "alib isn't used from",
  ],
  [
    "a folder that no library is used from",
    async () => ({ path: work.fixture.svcCopy }),
    "validation",
    "shared isn't used from",
  ],
  [
    "a library that isn't there",
    async () => ({ library: "nothing" }),
    "validation",
    "nothing isn't used from",
  ],
  [
    "a folder that is gone",
    async () => {
      await rm(work.fixture.shared, { recursive: true });
      return {};
    },
    "not-found",
    "There is no folder",
  ],
  [
    "a file in the folder's place",
    async () => {
      await rm(work.fixture.shared, { recursive: true });
      await writeFile(work.fixture.shared, "");
      return {};
    },
    "not-found",
    "There is no folder",
  ],
  [
    "a folder outside every Git repository",
    async () => {
      await rm(join(work.fixture.shared, ".git"), { recursive: true });
      return {};
    },
    "validation",
    "isn't in a Git repository",
  ],
  [
    "a folder that only the repository of the home folder holds",
    async () => {
      await rm(join(work.fixture.shared, ".git"), { recursive: true });
      await repositoryAt(work.fixture.root);
      return {};
    },
    "validation",
    "isn't in a Git repository",
  ],
  [
    "the home folder",
    async () => {
      await useFrom(await repositoryAt(work.fixture.root));
      return { path: work.fixture.root };
    },
    "validation",
    "takes in your whole home folder",
  ],
  [
    "a folder that holds the home folder",
    async () => {
      const above = dirname(work.fixture.root);
      await useFrom(above);
      return { path: above };
    },
    "validation",
    "takes in your whole home folder",
  ],
  [
    "a folder in the workspace",
    async () => {
      await app.store.add(app.workspace, work.fixture.shared);
      return {};
    },
    "validation",
    "is in the workspace already",
  ],
  [
    "a folder inside a repository of the workspace",
    async () => {
      const inside = join(work.fixture.svcLive, "libs/shared");
      await useFrom(await repositoryAt(inside));
      return { path: inside };
    },
    "validation",
    "is in the workspace already",
  ],
  [
    "a library of a repository that was removed",
    async () => {
      await app.store.drop(app.repository);
      return {};
    },
    "not-found",
    "No workspace that can be read has a repository",
  ],
])("%s isn't added", async (_, arrange, category, message) => {
  await repositoryAt(work.fixture.shared);
  const more = await arrange();
  const before = await added();
  expect(await add(more)).toEqual(refusal(category, message));
  expect(await added()).toEqual(before);
  expect(app.sent).toEqual([]);
});

test("two windows that add a folder at the same time add it once", async () => {
  const { shared, svcLive } = work.fixture;
  await repositoryAt(shared);
  const replies = await Promise.all([add(), add()]);
  expect(replies).toHaveLength(2);
  expect(replies).toContainEqual(
    refusal("validation", "is in the workspace already"),
  );
  expect(await added()).toEqual([["Work", svcLive, shared]]);
});

test("the folder goes to the library's own workspace, whichever is open", async () => {
  const { shared, svcLive } = work.fixture;
  await repositoryAt(shared);
  const { id } = await app.store.create("Other");
  await app.store.open(id);
  expect(await add()).toMatchObject({ ok: true });
  expect(await added()).toEqual([["Other"], ["Work", svcLive, shared]]);
});

test("a folder's name can't pass for another in what a refusal says", async () => {
  const path = join(work.folder, "a\u202Eb");
  await useFrom(path);
  expect(await add({ path })).toEqual(
    refusal("not-found", `${work.folder}/a\\u{202E}b`),
  );
});

test("no other path or name than the listed ones adds a folder", async () => {
  const { shared, svcLive } = work.fixture;
  await repositoryAt(shared);
  const record = join(svcLive, "uv.lock");
  const lock = await readFile(record, "utf8");
  const nearly = fc.constantFrom(
    `${shared}/`,
    `${shared}/.`,
    `${shared}/../shared`,
    shared.toUpperCase(),
    "../shared",
    `file://${shared}`,
    `${shared}\0`,
    "",
  );
  const other = fc.oneof(
    fc.record({ path: fc.oneof(nearly, fc.string({ unit: "binary" })) }),
    fc.record({
      library: fc.string().filter((name) => name !== "shared"),
    }),
  );
  await fc.assert(
    fc.asyncProperty(other, async (more) => {
      expect(await add(more)).toMatchObject({
        ok: false,
        error: {
          category: "validation",
          message: expect.stringContaining("isn't used from"),
        },
      });
    }),
    { numRuns: 40 },
  );
  expect(await added()).toEqual([["Work", svcLive]]);
  expect(await readFile(record, "utf8")).toBe(lock);
});
