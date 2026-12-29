import type * as fs from "node:fs/promises";
import {
  chmod,
  mkdir,
  realpath,
  rename,
  rm,
  rmdir,
  symlink,
  writeFile,
} from "node:fs/promises";
import { basename, join } from "node:path";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import {
  MOST_SAVED_PLACES,
  MOST_SAVED_TABS,
  type Reply,
} from "../host/contract.ts";
import { REAL_SYSTEM_MS } from "./support/limits.ts";
import { makeWork, type Opened, type Work } from "./support/work-folder.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });
vi.mock("node:fs/promises", { spy: true });

const disk = await vi.importActual<typeof fs>("node:fs/promises");

const { HOME } = process.env;
let work: Work;

beforeEach(async () => {
  work = await makeWork();
  onTestFinished(() => void vi.mocked(realpath).mockReset());
});

const UNKNOWN = "00000000-0000-4000-8000-000000000000";

function goneOf({ ask, repository }: Opened) {
  return async (...paths: string[]) => {
    const files = paths.map((path) => ({ repository, path }));
    const reply = (await ask("files.gone", { files })) as Reply<
      { path: string }[]
    >;
    return reply.ok ? reply.value.map(({ path }) => path) : reply;
  };
}

async function beforeEachLookup(
  act: (path: string) => Promise<void>,
): Promise<void> {
  vi.mocked(realpath).mockImplementation((async (
    path: string,
    how: "buffer",
  ) => {
    await act(path);
    return disk.realpath(path, how);
  }) as never);
}

test("only a file that isn't there any more is gone", async () => {
  await work.put("here.py", "folder/in.py", "closed/in.py");
  await symlink("nothing.py", join(work.folder, "leads-nowhere.py"));
  await symlink(work.fixture.shared, join(work.folder, "leads-out"));
  await chmod(join(work.folder, "closed"), 0);
  onTestFinished(() => chmod(join(work.folder, "closed"), 0o755));
  const gone = goneOf(await work.opened(work.folder));
  expect(
    await gone(
      "here.py",
      "folder",
      "closed/in.py",
      "leads-nowhere.py",
      "deleted.py",
      "deleted/in.py",
      "here.py/in.py",
      "leads-out/pyproject.toml",
      "../elsewhere.py",
      join(work.fixture.root, "secret.py"),
    ),
  ).toEqual([
    "deleted.py",
    "deleted/in.py",
    "here.py/in.py",
    "leads-out/pyproject.toml",
    "../elsewhere.py",
    join(work.fixture.root, "secret.py"),
  ]);
});

test("a name that the disk can't hold isn't gone", async () => {
  await work.put("here.py");
  const gone = goneOf(await work.opened(work.folder));
  const kept = process.platform === "darwin" ? [] : ["bad-\udce9.py"];
  expect(await gone("bad-\udce9.py")).toEqual(kept);
});

test("a library's file is gone once the environment has no such file", async () => {
  const { svcLive } = work.fixture;
  const gone = goneOf(await work.opened(svcLive));
  const library = join(svcLive, ".venv/lib/python3.13/site-packages");
  const file = join(library, "alib/__init__.py");
  expect(await gone(file)).toEqual([]);
  await rename(join(library, "alib"), join(library, "other"));
  expect(await gone(file)).toEqual([file]);
});

test("the standard library's file isn't gone while the environment can't be read", async () => {
  const { root, svcLive } = work.fixture;
  const gone = goneOf(await work.opened(svcLive));
  const file = join(root, "python/lib/python3.13/other.py");
  await writeFile(file, "");
  const config = join(svcLive, ".venv/pyvenv.cfg");
  expect(await gone(file)).toEqual([]);
  await rename(config, `${config}.away`);
  await mkdir(config);
  expect(await gone(file)).toEqual([]);
  await rmdir(config);
  await rename(`${config}.away`, config);
  await rm(file);
  expect(await gone(file)).toEqual([file]);
});

test("nothing is gone in a repository whose folder can't be listed", async () => {
  await work.put("here.py");
  const gone = goneOf(await work.opened(work.folder));
  onTestFinished(() => chmod(work.folder, 0o755).catch(() => {}));
  await beforeEachLookup(async (path) => {
    if (path.endsWith("a.py")) await chmod(work.folder, 0o300);
  });
  expect(await gone("a.py")).toEqual([]);
});

test("a mistake of the app while it looks for files isn't taken for an answer", async () => {
  const opened = await work.opened(work.folder);
  const mistake = new TypeError("a mistake");
  vi.spyOn(opened.store, "withRepository").mockRejectedValue(mistake);
  expect(await goneOf(opened)("a.py")).toMatchObject({
    error: { category: "internal" },
  });
});

test("a library's file isn't gone while its repository isn't trusted", async () => {
  const { tool } = work.fixture;
  // Cargo's home and rustup's are the user's.
  vi.stubEnv("HOME", HOME);
  const opened = await work.opened(tool);
  const { ask, repository } = opened;
  const file = "/registry/src/index/crate-1.0.0/src/lib.rs";
  expect(await goneOf(opened)(file)).toEqual([]);
  await ask("workspace.trust", { repository, path: tool });
  expect(await goneOf(opened)(file)).toEqual([file]);
});

test("nothing is gone in a repository that can't be found or isn't there", async () => {
  const opened = await work.opened(work.folder);
  await rm(work.folder, { recursive: true });
  expect(await goneOf(opened)("a.py")).toEqual([]);
  expect(
    await opened.ask("files.gone", {
      files: [{ repository: UNKNOWN, path: "a.py" }],
    }),
  ).toEqual({ ok: true, value: [] });
});

test("nothing is gone in a folder that is there but empty", async () => {
  const empty = join(work.fixture.root, "volume");
  await mkdir(empty);
  const gone = goneOf(await work.opened(empty));
  expect(await gone("a.py", "folder/b.py")).toEqual([]);
  await writeFile(join(empty, "other.py"), "");
  expect(await gone("a.py", "folder/b.py")).toEqual(["a.py", "folder/b.py"]);
});

test("nothing is gone when the folder goes while its files are looked for", async () => {
  const gone = goneOf(await work.opened(work.folder));
  await beforeEachLookup(async (path) => {
    if (path.endsWith("a.py")) await rm(work.folder, { recursive: true });
  });
  expect(await gone("a.py")).toEqual([]);
});

test("a disk that doesn't answer holds back no other repository", async () => {
  await work.put("slow.py");
  const opened = await work.opened(work.folder, 300);
  const other = await opened.store.add(opened.workspace, work.fixture.shared);
  await beforeEachLookup(async (path) => {
    if (path.endsWith("slow.py")) await new Promise(() => {});
  });
  const files = [
    { repository: opened.repository, path: "gone.py" },
    { repository: opened.repository, path: "slow.py" },
    { repository: other.id, path: "gone.py" },
  ];
  expect(await opened.ask("files.gone", { files })).toEqual({
    ok: true,
    value: [{ repository: other.id, path: "gone.py" }],
  });
});

test("no more files are looked for once the limit is over", async () => {
  await work.put("slow.py", "next.py");
  const opened = await work.opened(work.folder, 300);
  const slow = Promise.withResolvers<void>();
  const asked: string[] = [];
  await beforeEachLookup(async (path) => {
    asked.push(basename(path));
    if (path.endsWith("slow.py")) await slow.promise;
  });
  expect(await goneOf(opened)("slow.py", "next.py")).toEqual([]);
  slow.resolve();
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(asked).toContain("slow.py");
  expect(asked).not.toContain("next.py");
});

test("as many files are asked for as a state can name", async () => {
  await work.put("here.py");
  const gone = goneOf(await work.opened(work.folder));
  const most = MOST_SAVED_TABS + MOST_SAVED_PLACES;
  const names = Array.from({ length: most + 1 }, (_, index) => `${index}.py`);
  expect(await gone(...names.slice(2))).toEqual(names.slice(2));
  expect(await gone(...names.slice(1))).toEqual(names.slice(1));
  expect(await gone(...names)).toMatchObject({
    error: { category: "validation" },
  });
});
