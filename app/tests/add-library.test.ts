import { randomUUID } from "node:crypto";
import {
  chmod,
  mkdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import * as fc from "fast-check";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { Folders } from "../desktop/folders.ts";
import { git } from "./support/git.ts";
import { REAL_SYSTEM_MS } from "./support/limits.ts";
import { assertOnDisk } from "./support/on-disk.ts";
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
async function installFrom(folder: string): Promise<void> {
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
  await installFrom(part);
  expect(await add({ path: part })).toMatchObject({ value: { path: part } });
  git(around, ["commit", "--quiet", "--allow-empty", "-m", "First"]);
  const worktree = join(root, "code/worktree");
  git(around, ["worktree", "add", "--quiet", worktree]);
  await installFrom(worktree);
  expect(await add({ path: worktree })).toMatchObject({
    value: { path: worktree },
  });
});

test("a repository whose Git folder is elsewhere is one, and by a relative path", async () => {
  const { shared } = work.fixture;
  const elsewhere = join(work.folder, "elsewhere.git");
  git(shared, ["init", "--quiet", "--separate-git-dir", elsewhere]);
  await writeFile(
    join(shared, ".git"),
    `gitdir: ${relative(shared, elsewhere)}\r\n`,
  );
  expect(await add()).toMatchObject({ value: { path: shared } });
});

test("a file named .git counts up to its largest size", async () => {
  const { shared, svcLive } = work.fixture;
  const elsewhere = join(work.folder, "elsewhere.git");
  git(shared, ["init", "--quiet", "--separate-git-dir", elsewhere]);
  const ofSize = (bytes: number) =>
    writeFile(join(shared, ".git"), `gitdir: ${elsewhere}`.padEnd(bytes, "\n"));
  await ofSize(2_049);
  expect(await add()).toEqual(
    refusal("validation", "isn't in a Git repository"),
  );
  expect(await added()).toEqual([["Work", svcLive]]);
  await ofSize(2_048);
  expect(await add()).toMatchObject({ value: { path: shared } });
});

type Mark = [what: string, put: (mark: string) => Promise<unknown>];

test.each<Mark>([
  ["an empty folder", (mark) => mkdir(mark)],
  ["an empty file", (mark) => writeFile(mark, "")],
  ["a file as large as none is", (mark) => writeFile(mark, " ".repeat(20_000))],
  ["a link to nothing", (mark) => symlink("nothing", mark)],
  ["a file that leads to nothing", (mark) => writeFile(mark, "gitdir: gone\n")],
  [
    "a file that leads to another folder",
    (mark) => writeFile(mark, "gitdir: src\n"),
  ],
  ["a file with a broken path", (mark) => writeFile(mark, "gitdir: a\0b\n")],
])("%s named .git makes no repository", async (_, put) => {
  await put(join(work.fixture.shared, ".git"));
  expect(await add()).toEqual(
    refusal("validation", "isn't in a Git repository"),
  );
  expect(await added()).toEqual([["Work", work.fixture.svcLive]]);
});

test("whatever a file named .git says, only a Git folder makes a repository", async () => {
  const mark = join(work.fixture.shared, ".git");
  const text = fc.oneof(
    fc.string({ unit: "binary" }),
    fc.string({ unit: "binary" }).map((path) => `gitdir: ${path}`),
  );
  await assertOnDisk(
    fc.asyncProperty(text, async (written) => {
      await writeFile(mark, written);
      expect(await add()).toEqual(
        refusal("validation", "isn't in a Git repository"),
      );
    }),
    { numRuns: 40 },
  );
});

test("only the real path of a folder behind a symbolic link is added", async () => {
  const { root, shared } = work.fixture;
  await repositoryAt(shared);
  const link = join(root, "link");
  await symlink(shared, link);
  await installFrom(link);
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
      await installFrom(await repositoryAt(join(work.folder, "new")));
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
      await installFrom(await repositoryAt(work.fixture.root));
      return { path: work.fixture.root };
    },
    "validation",
    "takes in your whole home folder",
  ],
  [
    "a folder that holds the home folder",
    async () => {
      const above = dirname(work.fixture.root);
      await installFrom(above);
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
      await installFrom(await repositoryAt(inside));
      return { path: inside };
    },
    "validation",
    "is in the workspace already",
  ],
  [
    "a folder inside Git's own folder",
    async () => {
      const inside = join(work.fixture.shared, ".git/hooks");
      await mkdir(inside, { recursive: true });
      await installFrom(inside);
      return { path: inside };
    },
    "validation",
    "isn't in a Git repository",
  ],
  [
    "a folder inside Git's own folder, named in capitals",
    async () => {
      const mark = join(work.fixture.shared, ".git");
      await rename(mark, join(work.fixture.shared, ".GIT"));
      const inside = join(work.fixture.shared, ".GIT/hooks");
      await mkdir(inside, { recursive: true });
      await installFrom(inside);
      return { path: inside };
    },
    "validation",
    "isn't in a Git repository",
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

/** macOS has more paths to a folder, which stay as they are without links. */
const otherNames = ["/System/Volumes/Data", "/.nofollow"];

test.runIf(process.platform === "darwin").each(otherNames)(
  "a folder of the workspace isn't added by its path below %s",
  async (above) => {
    const { shared, svcLive } = work.fixture;
    await repositoryAt(shared);
    await repositoryAt(svcLive);
    const inside = await repositoryAt(join(svcLive, "libs/shared"));
    await app.store.add(app.workspace, shared);
    const before = await added();
    for (const path of [svcLive, shared, inside]) {
      await installFrom(above + path);
      expect(await add({ path: above + path })).toEqual(
        refusal("validation", `${above + path} is in the workspace already`),
      );
    }
    expect(await added()).toEqual(before);
  },
);

test.runIf(process.platform === "darwin")(
  "a folder added by another path holds what is in it",
  async () => {
    const { shared } = work.fixture;
    await repositoryAt(shared);
    await app.store.add(app.workspace, `/System/Volumes/Data${shared}`);
    const before = await added();
    expect(await add()).toEqual(
      refusal("validation", "is in the workspace already"),
    );
    expect(await added()).toEqual(before);
  },
);

/** Gives a folder that nobody can open until the test is over. */
async function lockedAt(folder: string): Promise<string> {
  await mkdir(folder, { recursive: true });
  await chmod(folder, 0);
  onTestFinished(() => chmod(folder, 0o700));
  return folder;
}

test("folders of the workspace that can't be asked hold nothing up", async () => {
  const { shared, svcLive } = work.fixture;
  await repositoryAt(shared);
  const locked = join(work.folder, "locked/one");
  const gone = join(work.folder, "gone");
  await mkdir(locked, { recursive: true });
  await mkdir(gone);
  await app.store.add(app.workspace, locked);
  await app.store.add(app.workspace, gone);
  await rm(gone, { recursive: true });
  await lockedAt(dirname(locked));
  expect(await add()).toMatchObject({ value: { path: shared } });
  expect(await added()).toEqual([["Work", svcLive, locked, gone, shared]]);
});

test.runIf(process.platform === "darwin")(
  "a folder that is gone isn't one with no path on the usual volume",
  async () => {
    const path = `/.nofollow${await repositoryAt(work.fixture.shared)}`;
    const gone = join(work.folder, "gone");
    await mkdir(gone);
    await app.store.add(app.workspace, gone);
    await rm(gone, { recursive: true });
    await installFrom(path);
    expect(await add({ path })).toMatchObject({ value: { path } });
  },
);

test("a folder added while the others are compared stops the next", async () => {
  const { shared, svcLive } = work.fixture;
  await repositoryAt(shared);
  const other = await repositoryAt(join(work.folder, "other"));
  const { around } = Folders.prototype;
  const compare = vi.spyOn(Folders.prototype, "around");
  onTestFinished(() => compare.mockRestore());
  compare.mockImplementationOnce(async function (this: Folders, ...asked) {
    const found = await around.apply(this, asked);
    await app.store.add(app.workspace, other);
    return found;
  });
  expect(await add()).toEqual(
    refusal("unavailable", "The workspace changed meanwhile"),
  );
  expect(await added()).toEqual([["Work", svcLive, other]]);
  expect(await add()).toMatchObject({ value: { path: shared } });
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
  await installFrom(path);
  expect(await add({ path })).toEqual(
    refusal("not-found", `${work.folder}/a\\u{202E}b`),
  );
});

const messageOf = async (reply: Promise<unknown>) =>
  ((await reply) as { error: { message: string } }).error.message;

test("what the disk says of a folder shows its name like the entry", async () => {
  const path = await lockedAt(join(work.folder, "a\u202Eb\nc "));
  await installFrom(path);
  const message = await messageOf(add({ path }));
  expect(message).toContain(`${work.folder}/a\\u{202E}b\\u{A}c\\u{20}`);
  expect(message).not.toMatch(/\u202E/);
});

test("a library's name writes no line of its own into a refusal", async () => {
  const message = await messageOf(add({ library: "x\nAdded." }));
  expect(message).toContain("x\\u{A}Added. isn't used from");
  expect(message).not.toContain("\n");
});

test("where a link leads writes no line of its own into a refusal", async () => {
  const { shared } = work.fixture;
  await repositoryAt(shared);
  const moved = join(work.folder, "x\nAdded.");
  const { canonical } = Folders.prototype;
  const lookUp = vi.spyOn(Folders.prototype, "canonical");
  onTestFinished(() => lookUp.mockRestore());
  lookUp.mockImplementationOnce(async function (this: Folders, folder) {
    await rename(shared, moved);
    await symlink(moved, shared);
    return canonical.call(this, folder);
  });
  const message = await messageOf(add());
  expect(message).toContain(`leads to ${work.folder}/x\\u{A}Added. now`);
  expect(message).not.toContain("\n");
});

test("a refusal keeps the ends of its own lines", async () => {
  const data = join(work.fixture.root, "data/workspaces");
  await writeFile(join(data, `${randomUUID()}.json`), "{}");
  await app.store.drop(app.repository);
  const message = await messageOf(add());
  expect(message).toContain("the app leaves it as it is:\n");
  expect(message).not.toContain("\\u{A}");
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
  await assertOnDisk(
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
