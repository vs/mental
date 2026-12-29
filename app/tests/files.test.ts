import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  statfs,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import * as fc from "fast-check";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { Access } from "../desktop/access.ts";
import { Failure } from "../desktop/failure.ts";
import { follow } from "../desktop/files/follow.ts";
import { readSource } from "../desktop/files/read.ts";
import { LIST_LIMIT_MS, listFiles } from "../desktop/files/tree.ts";
import { awaitWatches } from "../desktop/files/watch.ts";
import { Folders } from "../desktop/folders.ts";
import { run, userEnvironment } from "../desktop/programs.ts";
import { changesAt, gone } from "../desktop/servers/changes.ts";
import type { Repository } from "../host/contract.ts";
import { changesLibraries } from "../ui/state/libraries.ts";
import { block } from "./support/block.ts";
import type { Fixture } from "./support/fixture.ts";
import { git, track } from "./support/git.ts";
import { REAL_SYSTEM_MS, SYSTEM_WAIT } from "./support/limits.ts";
import { assertOnDisk } from "./support/on-disk.ts";
import { standIn } from "./support/stand-in.ts";
import { foldersFollowed, followNothing } from "./support/told-changes.ts";
import {
  makeWork,
  type Opened,
  systemError,
  type Work,
  watched,
} from "./support/work-folder.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

vi.mock("node:fs", { spy: true });
vi.mock("node:fs/promises", { spy: true });
vi.mock("../desktop/files/follow.ts", { spy: true });
vi.mock("../desktop/programs.ts", { spy: true });

let fixture: Fixture;
let folder: string;
let put: Work["put"];
let opened: Work["opened"];

beforeEach(async () => {
  followNothing();
  ({ fixture, folder, put, opened } = await makeWork());
});

function repositoryAt(path: string): Repository {
  return {
    id: "6f0f2f0e-55a5-4c0e-9a55-0f7e35a1c001",
    name: "work",
    path,
    shownPath: path,
    languages: [],
    state: "present",
    trusted: false,
  };
}

const list = (path = folder) => listFiles(repositoryAt(path));

/** Records a submodule, as a clone holds one whose files weren't fetched. */
function trackSubmodule(path: string): void {
  const commit = "1234567890123456789012345678901234567890";
  const entry = `160000,${commit},${path}`;
  git(folder, ["update-index", "--add", "--cacheinfo", entry]);
}

test("Git's files are listed, with untracked ones and without ignored ones", async () => {
  git(folder, ["init", "-q"]);
  await put("b.py", "src/a.py", "src/A.py2", "build/out.o", "new file.py");
  await writeFile(join(folder, ".gitignore"), "build/\n");
  git(folder, ["add", "b.py", "src"]);
  expect(await list()).toEqual([
    ".gitignore",
    "b.py",
    "new file.py",
    "src/A.py2",
    "src/a.py",
  ]);
});

test("a deleted file that Git still tracks is left out", async () => {
  git(folder, ["init", "-q"]);
  await put("gone.py", "kept.py", "was-folder/x.py");
  git(folder, ["add", "."]);
  await rm(join(folder, "gone.py"));
  await rm(join(folder, "was-folder"), { recursive: true });
  await put("was-folder");
  expect(await list()).toEqual(["kept.py", "was-folder"]);
});

test("a file in conflict is listed once", async () => {
  git(folder, ["init", "-q"]);
  await put("a.py");
  const blob = git(folder, ["hash-object", "-w", "a.py"]).trim();
  const stages = [1, 2, 3].map((stage) => `100644 ${blob} ${stage}\ta.py\n`);
  git(folder, ["update-index", "--index-info"], stages.join(""));
  expect(await list()).toEqual(["a.py"]);
});

test("a script the repository names as its file monitor isn't run", async () => {
  git(folder, ["init", "-q"]);
  await put("a.py");
  git(folder, ["add", "."]);
  const ran = join(fixture.root, "ran");
  const script = await standIn(join(folder, "monitor"), `echo ran > "${ran}"`);
  git(folder, ["config", "core.fsmonitor", script]);
  expect(await list()).toEqual(["a.py", "monitor"]);
  await expect(lstat(ran)).rejects.toThrow("ENOENT");
});

test("a folder inside a repository lists its own files only", async () => {
  git(folder, ["init", "-q"]);
  await put("outside.py", "part/inside.py", "part/deep/more.py");
  expect(await list(join(folder, "part"))).toEqual([
    "deep/more.py",
    "inside.py",
  ]);
});

test("the files of submodules and nested repositories are listed", async () => {
  git(folder, ["init", "-q"]);
  await put("top.py", "nested/n.py", "module/m.py", "module/deep/d.py");
  for (const name of ["nested", "module", "module/deep"]) {
    git(join(folder, name), ["init", "-q"]);
  }
  await put("not-fetched/.keep");
  await rm(join(folder, "not-fetched/.keep"));
  trackSubmodule("module");
  trackSubmodule("not-fetched");
  expect(await list()).toEqual([
    "module/deep/d.py",
    "module/m.py",
    "nested/n.py",
    "top.py",
  ]);
});

test("a submodule whose .git is empty is walked", async () => {
  git(folder, ["init", "-q"]);
  await put("part/a.py");
  trackSubmodule("part");
  await mkdir(join(folder, "part/.git"));
  expect(await list(join(folder, "part"))).toEqual(["a.py"]);
  expect(await list()).toEqual(["part/a.py"]);
});

test("files in a submodule's folder that has no .git are listed", async () => {
  git(folder, ["init", "-q"]);
  await put("part/a.py");
  trackSubmodule("part");
  expect(await list()).toEqual(["part/a.py"]);
});

test("a submodule can hold more files than a call takes arguments", async () => {
  git(folder, ["init", "-q"]);
  await put("part/.git/HEAD");
  trackSubmodule("part");
  const files = Array.from({ length: 150_000 }, (_, number) => ({
    name: Buffer.from(`${number}`),
    isDirectory: () => false,
  }));
  vi.mocked(readdir).mockResolvedValueOnce(files as never);
  expect(await list()).toHaveLength(150_000);
});

test("an added folder that the repository around it ignores is walked", async () => {
  git(folder, ["init", "-q"]);
  await put("part/a.py", "part/node_modules/x.js");
  await writeFile(join(folder, ".gitignore"), "part/\n");
  expect(await list(join(folder, "part"))).toEqual(["a.py"]);
});

test("a repository that ignores all its files has none to list", async () => {
  git(folder, ["init", "-q"]);
  await writeFile(join(folder, ".gitignore"), "*\n");
  expect(await list()).toEqual([]);
});

test("what Git tracks behind a link isn't listed, only the link", async () => {
  const outside = join(fixture.root, "outside");
  await mkdir(join(outside, "module"), { recursive: true });
  git(join(outside, "module"), ["init", "-q"]);
  await writeFile(join(outside, "module/private.py"), "");
  git(folder, ["init", "-q"]);
  await put("was-folder/module/private.py", "was-folder/deep/a.py");
  git(folder, ["add", "was-folder/deep"]);
  trackSubmodule("was-folder/module");
  await rm(join(folder, "was-folder"), { recursive: true });
  await symlink(outside, join(folder, "was-folder"));
  await mkdir(join(outside, "deep"));
  await writeFile(join(outside, "deep/a.py"), "");
  expect(await list()).toEqual(["was-folder"]);
});

test("outside Git, environments, builds and packages are left out", async () => {
  await put(
    "a.py",
    ".hidden",
    ".venv/lib/x.py",
    "target/debug/x",
    "sub/node_modules/x.js",
    "sub/target/x",
    "sub/b.py",
    "tools/target",
    "nested/.git/HEAD",
    "nested/c.py",
  );
  expect(await list()).toEqual([
    ".hidden",
    "a.py",
    "nested/c.py",
    "sub/b.py",
    "tools/target",
  ]);
});

test.each([true, false])(
  "what mentalc writes isn't listed (Git: %s)",
  async (withGit) => {
    if (withGit) git(folder, ["init", "-q"]);
    await put(".mental/model/a.jsonl", "sub/.mental/b", ".mentalist", "a.py");
    if (withGit) git(folder, ["add", "."]);
    expect(await list()).toEqual([".mentalist", "a.py"]);
  },
);

test.each([true, false])(
  "links are listed and not followed (Git: %s)",
  async (withGit) => {
    if (withGit) git(folder, ["init", "-q"]);
    await put("real/a.py");
    await symlink(fixture.shared, join(folder, "outside"));
    await symlink("..", join(folder, "real/loop"));
    await symlink("nowhere", join(folder, "dangling"));
    expect(await list()).toEqual([
      "dangling",
      "outside",
      "real/a.py",
      "real/loop",
    ]);
  },
);

test.each([true, false])(
  "names keep spaces, accents and newlines (Git: %s)",
  async (withGit) => {
    if (withGit) git(folder, ["init", "-q"]);
    const names = [
      ' "q" \\ ',
      "line\nbreak.py",
      "\u00e9t\u00e9.py",
      "\ufb01.py",
    ];
    await put(...names);
    expect(await list()).toEqual(names);
  },
);

test.each([true, false])(
  "an accent stored in two parts is listed as one (Git: %s)",
  async (withGit) => {
    if (withGit) git(folder, ["init", "-q"]);
    await put("e\u0301te.py");
    expect(await list()).toEqual(["\u00e9te.py"]);
  },
);

const bytes = (name: string) => Buffer.from(name, "latin1");
const RAW = "bad-\udce9.py";
const NOT_HELD = "bad-\\xE9.py isn't on the disk";

type Volume = readonly [platform: string, type: number, code: string];

/** Answers for every name that isn't UTF-8 as a disk without it does. */
function onVolume(...[platform, type, code]: Volume): void {
  const system = vi.spyOn(process, "platform", "get");
  system.mockReturnValue(platform as "darwin");
  vi.mocked(statfs).mockImplementation((async (path: string) => ({
    type: path === "/" ? 26 : type,
  })) as never);
  const answers = (onDisk: (...given: never[]) => unknown) =>
    (async (...given: never[]) => {
      if (Buffer.isBuffer(given[0])) throw systemError(code);
      return onDisk(...given);
    }) as never;
  vi.mocked(lstat).mockImplementation(answers(fs.lstatSync));
  vi.mocked(realpath).mockImplementation(answers(fs.realpathSync));
  onTestFinished(() => {
    system.mockRestore();
    for (const each of [statfs, lstat, realpath]) vi.mocked(each).mockReset();
  });
}

test.each<[string, Volume, boolean]>([
  ["a Mac's own disk", ["darwin", 26, "ENOENT"], true],
  [
    "another disk of a Mac, where it was deleted",
    ["darwin", 25, "ENOENT"],
    false,
  ],
  ["a disk of Linux, where it was deleted", ["linux", 26, "ENOENT"], false],
  ["a memory card of a Mac", ["darwin", 24, "EINVAL"], true],
  ["a disk for UTF-8 only", ["linux", 26, "EILSEQ"], true],
  ["a path too long", ["darwin", 26, "ENAMETOOLONG"], false],
])(
  "a tracked name that isn't UTF-8 is listed if it can't be there: %s",
  async (_, volume, isListed) => {
    git(folder, ["init", "-q"]);
    await put("a.py");
    track(folder, bytes("bad-\xe9.py"));
    track(folder, bytes("d\xe9/in.py"));
    track(folder, bytes("gone/bad-\xe9.py"));
    track(folder, bytes("gone/a.py"));
    onVolume(...volume);
    const raw = [RAW, "d\udce9/in.py", `gone/${RAW}`];
    expect(await list()).toEqual(["a.py", ...(isListed ? raw : [])]);

    const { ask, repository } = await opened(folder);
    expect(await ask("files.read", { repository, path: RAW })).toEqual(
      isListed
        ? {
            ok: false,
            error: {
              category: "unavailable",
              message: expect.stringContaining(NOT_HELD),
            },
          }
        : { ok: true, value: { kind: "deleted" } },
    );
  },
);

test("an error in looking for a name that isn't UTF-8 isn't taken for none", async () => {
  git(folder, ["init", "-q"]);
  track(folder, bytes("bad-\xe9.py"));
  onVolume("darwin", 26, "EIO");
  await expect(list()).rejects.toMatchObject({
    category: "unavailable",
    message: expect.stringContaining(`${folder}/bad-\\xE9.py can't be read`),
  });
  const { ask, repository } = await opened(folder);
  expect(await ask("files.read", { repository, path: RAW })).toMatchObject({
    error: {
      message: expect.stringContaining(
        `${folder}/bad-\\xE9.py can't be opened`,
      ),
    },
  });
});

test("a disk that goes while a name is looked for has no such file", async () => {
  git(folder, ["init", "-q"]);
  track(folder, bytes("bad-\xe9.py"));
  onVolume("darwin", 26, "ENOENT");
  vi.mocked(statfs).mockRejectedValue(systemError("ENOENT"));
  expect(await list()).toEqual([]);
});

test("a disk that can't tell what it is fails the request, and says so", async () => {
  git(folder, ["init", "-q"]);
  track(folder, bytes("bad-\xe9.py"));
  const { ask, repository } = await opened(folder);
  onVolume("darwin", 26, "ENOENT");
  vi.mocked(statfs).mockRejectedValue(systemError("EIO"));
  const error = {
    category: "unavailable",
    message: `${folder} can't be read: Error: EIO: injected. Make it readable for you, then try again.`,
  };
  const answer = { ok: false, error };
  expect(await ask("files.list", { repository })).toEqual(answer);
  expect(await ask("files.read", { repository, path: RAW })).toEqual(answer);
});

const rawPath = (parent: string) =>
  Buffer.concat([Buffer.from(`${parent}/`), bytes("bad-\xe9.py")]);

test.each(["navigation.hover", "navigation.declaration", "usages.find"])(
  "%s asks no server about a file whose name isn't UTF-8, and reads no other",
  async (request) => {
    const { ask, repository } = await opened(folder);
    const place = { repository, path: RAW, line: 0, column: 0 };
    vi.mocked(realpath).mockClear();
    const search = "6f0f2f0e-55a5-4c0e-9a55-0f7e35a1c002";
    const asked = request === "usages.find" ? { search, place } : place;
    expect(await ask(request, asked)).toEqual({
      ok: false,
      error: {
        category: "validation",
        message:
          "The name of bad-\\xE9.py isn't UTF-8, so no language server can be asked about the file. Rename it to find declarations and usages from it.",
      },
    });
    const read = vi.mocked(realpath).mock.calls.map(([path]) => String(path));
    expect(read.filter((path) => path.includes("bad-"))).toEqual([]);
  },
);

test("a file is opened by the bytes of its name, and named in what is said", async () => {
  const file = join(folder, RAW);
  const shown = `${folder}/bad-\\xE9.py`;
  vi.mocked(open).mockRejectedValueOnce(systemError("EACCES"));
  await expect(readSource(file)).rejects.toThrow(`${shown} can't be read: `);
  vi.mocked(open).mockResolvedValueOnce({
    stat: async () => lstat(folder),
    close: async () => {},
  } as never);
  await expect(readSource(file)).rejects.toThrow(`${shown} isn't a file, `);
  expect(vi.mocked(open).mock.calls.map(([path]) => path)).toEqual([
    rawPath(folder),
    rawPath(folder),
  ]);
});

test("a file is looked for by the bytes of its name, and named when refused", async () => {
  vi.mocked(realpath).mockClear();
  vi.mocked(lstat).mockClear();
  await expect(new Access().check(join(folder, RAW))).rejects.toThrow(
    `${folder}/bad-\\xE9.py is outside the workspace's repositories`,
  );
  expect(vi.mocked(realpath).mock.calls[0]?.[0]).toEqual(rawPath(folder));
  expect(vi.mocked(lstat).mock.calls[0]?.[0]).toEqual(rawPath(folder));
});

/** Has the disk say that a folder is at a path whose name isn't UTF-8. */
function leadsToRaw(folder: string): void {
  vi.mocked(realpath).mockImplementation((async (
    path: string,
    encoding?: "buffer",
  ) => {
    const found =
      path === folder
        ? Buffer.from(`${fixture.root}/d\xe9`, "latin1")
        : Buffer.from(fs.realpathSync(path));
    return encoding === "buffer" ? found : found.toString();
  }) as never);
  onTestFinished(() => void vi.mocked(realpath).mockReset());
}

test("a repository in a folder whose name isn't UTF-8 is refused", async () => {
  const link = join(fixture.root, "link");
  await symlink(folder, link);
  const { ask, pick, workspace } = await opened(folder);
  leadsToRaw(link);
  pick(link);
  expect(await ask("workspace.add", { workspace })).toEqual({
    ok: false,
    error: {
      category: "validation",
      message: `The folder ${link} is at ${fixture.root}/d\\xE9, whose name isn't UTF-8, so the app can't run Git or a language server there. Rename that folder, then pick it again.`,
    },
  });
});

test("a folder isn't there if its path leads to one whose name isn't UTF-8", async () => {
  const path = join(fixture.root, "d\ufffd");
  await mkdir(path);
  leadsToRaw(path);
  const added = { ...repositoryAt(path), path };
  expect(await new Folders(REAL_SYSTEM_MS).describe(added)).toMatchObject({
    state: "missing",
  });
});

test("a tracked name that isn't UTF-8 isn't listed behind a link", async () => {
  git(folder, ["init", "-q"]);
  track(folder, bytes("link/bad-\xe9.py"));
  await symlink(fixture.shared, join(folder, "link"));
  onVolume("darwin", 26, "ENOENT");
  expect(await list()).toEqual(["link"]);
});

const readBuffers = () =>
  readdir(folder, { withFileTypes: true, encoding: "buffer" });

const entry = (name: string, isDirectory = false) => ({
  name: bytes(name),
  isDirectory: () => isDirectory,
});

test("outside Git, names that aren't UTF-8 are listed", async () => {
  vi.mocked(readdir)
    .mockResolvedValueOnce([
      entry("bad-\xe9.py"),
      entry("d\xe9", true),
    ] as never)
    .mockResolvedValueOnce([entry("\xff")] as never);
  expect(await list()).toEqual([RAW, "d\udce9/\udcff"]);
  expect(vi.mocked(readdir).mock.lastCall?.[0]).toEqual(
    Buffer.concat([Buffer.from(`${folder}/`), bytes("d\xe9")]),
  );
});

test("a repository in a folder whose name isn't UTF-8 is walked", async () => {
  git(folder, ["init", "-q"]);
  track(folder, bytes("d\xe9"));
  const itself = await lstat(folder);
  vi.mocked(lstat).mockImplementation((async (path: string) =>
    Buffer.isBuffer(path) ? itself : fs.lstatSync(path)) as never);
  onTestFinished(() => void vi.mocked(lstat).mockReset());
  vi.mocked(readdir).mockResolvedValueOnce([
    entry("a.py"),
    entry(".git", true),
  ] as never);
  expect(await list()).toEqual(["d\udce9/a.py"]);
});

test("a link to a name that isn't UTF-8 leads to that name", async () => {
  await put("link.py");
  const access = new Access();
  access.allow(folder);
  vi.mocked(realpath).mockResolvedValueOnce(
    Buffer.concat([Buffer.from(`${folder}/`), bytes("bad-\xe9.py")]) as never,
  );
  expect(await access.check(join(folder, "link.py"))).toBe(join(folder, RAW));
});

test.runIf(process.platform === "linux")(
  "a file whose name isn't UTF-8 is read, not one with a name like it",
  async () => {
    const { ask, repository } = await opened(folder);
    const read = (path: string) => ask("files.read", { repository, path });
    const at = (name: string) =>
      Buffer.concat([Buffer.from(`${folder}/`), bytes(name)]);
    await mkdir(at("d\xe9"));
    await put("bad-\ufffd.py", "d\ufffd/in.py");
    await writeFile(at("bad-\xe9.py"), "the raw one\n");
    await writeFile(at("d\xe9/in.py"), "in the raw one\n");
    await symlink(bytes("bad-\xe9.py"), join(folder, "link.py"));
    git(folder, ["init", "-q"]);
    const all = [
      "bad-\udce9.py",
      "bad-\ufffd.py",
      "d\udce9/in.py",
      "d\ufffd/in.py",
      "link.py",
    ];
    expect(await list()).toEqual(all);
    await rm(join(folder, ".git"), { recursive: true });
    expect(await list()).toEqual(all);
    for (const [path, text] of [
      [RAW, "the raw one\n"],
      ["link.py", "the raw one\n"],
      ["d\udce9/in.py", "in the raw one\n"],
      ["bad-\ufffd.py", "bad-\ufffd.py\n"],
    ] as const) {
      expect(await read(path)).toMatchObject({ value: { kind: "text", text } });
    }
    await rm(at("bad-\xe9.py"));
    expect(await read(RAW)).toEqual({ ok: true, value: { kind: "deleted" } });
  },
);

const fileName = fc
  .string({ unit: "grapheme", minLength: 1, maxLength: 20 })
  .map((name) => name.replaceAll(/[/\0]/g, "_").normalize("NFC"))
  .filter((name) => !/^\.{1,2}$|^\.git/i.test(name.normalize("NFKC")));

test("any file name is listed, the same with Git and without", async () => {
  const walked = join(fixture.root, "walked");
  await mkdir(walked);
  git(folder, ["init", "-q"]);
  await assertOnDisk(
    fc.asyncProperty(fileName, async (name) => {
      const made = await writeFile(join(walked, name), "").then(
        () => true,
        () => false,
      );
      fc.pre(made);
      try {
        await writeFile(join(folder, name), "");
        expect(await list(walked)).toEqual([name]);
        expect(await list()).toEqual([name]);
      } finally {
        await rm(join(walked, name), { force: true });
        await rm(join(folder, name), { force: true });
      }
    }),
    { numRuns: 20 },
  );
});

async function findProgramsIn(path: string): Promise<void> {
  const env = { ...(await userEnvironment()), PATH: path };
  vi.mocked(userEnvironment).mockResolvedValueOnce(env);
}

async function withGit(body: string): Promise<string> {
  const bin = join(fixture.root, "bin");
  await standIn(join(bin, "git"), body);
  const path = `${bin}:/usr/bin:/bin`;
  await findProgramsIn(path);
  return path;
}

test.each([
  "../outside",
  "../work",
  "part/../../outside",
  ".",
  "./part",
  "/part",
  "part//deep",
  ".git",
  ".GIT/hooks",
])("an entry that Git itself refuses is no file: %s", async (entry) => {
  await put("a.py", "part/deep/b.py", ".git/hooks/run", "../outside/c.py");
  await withGit(`printf 'a.py\\0${entry}\\0'`);
  const started = vi.mocked(run).mock.calls.length;
  expect(await list()).toEqual(["a.py"]);
  expect(vi.mocked(run).mock.calls.length).toBe(started + 1);
});

test("Git's own variables don't lead it elsewhere, and it installs nothing", async () => {
  await put("args", "env");
  await withGit(
    `printf '%s ' "$@" > args; /usr/bin/env > env; printf 'env\\0'`,
  );
  vi.stubEnv("GIT_DIR", "/elsewhere");
  expect(await list()).toEqual(["env"]);
  expect(await readFile(join(folder, "args"), "utf8")).toBe(
    "-c core.fsmonitor=false -c protocol.allow=never ls-files --cached --others --exclude-standard -z ",
  );
  const env = (await readFile(join(folder, "env"), "utf8")).split("\n");
  expect(env.filter((line) => line.startsWith("GIT_"))).toEqual([
    "GIT_NO_LAZY_FETCH=1",
  ]);
  expect(env).toContain("LC_ALL=C");
  expect(env).toContain("MISE_AUTO_INSTALL=0");
  expect(env).toContain("MISE_SAFE=1");
});

const dubious = `fatal: detected dubious ownership in repository at '/work'
To add an exception for this directory, call:

	git config --global --add safe.directory /work`;

test.each([
  ["another user's repository", dubious, 128],
  [
    "a .git file that leads nowhere",
    "fatal: not a git repository: (null)",
    128,
  ],
  ["no developer tools", "xcrun: error: invalid active developer path", 1],
])("Git failing for %s is a failure that says why", async (_, text, code) => {
  await put("a.py");
  await withGit(`cat >&2 <<'END'\n${text}\nEND\nexit ${code}`);
  await expect(list()).rejects.toMatchObject({
    category: "unavailable",
    message: expect.stringContaining(text),
  });
});

test("a missing Git is a failure that names it", async () => {
  await findProgramsIn(fixture.root);
  await expect(list()).rejects.toMatchObject({
    category: "unavailable",
    message: expect.stringMatching(/^git can't be started: .*Install it/s),
  });
});

test("Git past its limit is a failure", async () => {
  await withGit("sleep 60");
  await expect(listFiles(repositoryAt(folder), 200)).rejects.toMatchObject({
    category: "unavailable",
    message: expect.stringContaining("0.2 s"),
  });
});

test("a list isn't ended for time in which the app was blocked", async () => {
  await withGit("sleep 0.5; printf 'a.py\\0'");
  await put("a.py");
  const listed = listFiles(repositoryAt(folder), 1_500);
  await pause(200);
  block(2_000);
  expect(await listed).toEqual(["a.py"]);
});

test("the limit is one for all repositories in a list", async () => {
  const names = ["a", "b", "c", "d", "e", "f"];
  await put(...names.map((name) => `${name}/x`));
  const printed = names.map((name) => `${name}/\\0`).join("");
  await withGit(
    `if [ -d a ]; then printf '${printed}'; else sleep 0.1; printf 'x\\0'; fi`,
  );
  await expect(listFiles(repositoryAt(folder), 300)).rejects.toMatchObject({
    category: "unavailable",
    message: expect.stringMatching(
      /files of .*work took longer than 0\.3 s.* or add a smaller folder instead\.$/,
    ),
  });
});

/** Answers with what was found once a limit of 0.3 s is over. */
const comesLate = (found: unknown) =>
  (async () => {
    await pause(350);
    return found;
  }) as never;

const expectLimitReached = () =>
  expect(listFiles(repositoryAt(folder), 300)).rejects.toMatchObject({
    category: "unavailable",
    message: expect.stringContaining("0.3 s"),
  });

test("the limit also ends a walk", async () => {
  await put("part/a.py");
  const found = await readBuffers();
  await withGit("echo 'fatal: not a git repository (or any parent)' >&2");
  vi.mocked(readdir).mockImplementationOnce(comesLate(found));
  await expectLimitReached();
});

test("a list goes no further once what asked for it has ended", async () => {
  await put("part/a.py");
  await withGit("echo 'fatal: not a git repository (or any parent)' >&2");
  const request = new AbortController();
  vi.mocked(readdir).mockImplementationOnce((async () => {
    request.abort(new Error("It has ended."));
    return readBuffers();
  }) as never);
  await expect(
    listFiles(repositoryAt(folder), LIST_LIMIT_MS, request.signal),
  ).rejects.toThrow("It has ended.");
});

test("the limit also ends the looks at what Git printed", async () => {
  await put("a.py");
  const found = await lstat(join(folder, "a.py"));
  await withGit("printf 'a.py\\0'");
  vi.mocked(lstat).mockImplementationOnce(comesLate(found));
  await expectLimitReached();
});

test.each([
  [999, 999],
  [1_000, 1_000],
  [1_001, 1_000],
])("of %s files, %s are looked at at once", async (count, most) => {
  await put("a.py");
  const found = await lstat(join(folder, "a.py"));
  await withGit(`seq -f '%04g' ${count} | tr '\\n' '\\0'`);
  let looks = 0;
  let highest = 0;
  vi.mocked(lstat).mockImplementation((async () => {
    looks += 1;
    highest = Math.max(highest, looks);
    await pause(1);
    looks -= 1;
    return found;
  }) as never);
  onTestFinished(() => void vi.mocked(lstat).mockReset());
  const files = await list();
  expect(files).toHaveLength(count);
  expect(highest).toBe(most);
});

test("an error in checking a listed file isn't taken for a deleted one", async () => {
  git(folder, ["init", "-q"]);
  await put("a.py");
  vi.mocked(lstat).mockRejectedValueOnce(systemError("EIO"));
  await expect(list()).rejects.toMatchObject({
    category: "unavailable",
    message: expect.stringContaining(join(folder, "a.py")),
  });
});

test.each([true, false])(
  "a folder that can't be read fails the list by name (Git: %s)",
  async (withGit) => {
    if (withGit) git(folder, ["init", "-q"]);
    await put("a.py", "locked/b.py");
    await chmod(join(folder, "locked"), 0);
    const failure = await list().catch((error: unknown) => error);
    await chmod(join(folder, "locked"), 0o700);
    expect(failure).toMatchObject({
      category: "unavailable",
      message: expect.stringMatching(/locked.*denied/s),
    });
  },
);

test("a folder deleted while the files are walked holds nothing", async () => {
  await put("a.py", "gone/b.py");
  const found = await readBuffers();
  vi.mocked(readdir).mockResolvedValueOnce(found as never);
  await rm(join(folder, "gone"), { recursive: true });
  expect(await list()).toEqual(["a.py"]);
});

test("a file too large is refused before its content is loaded", async () => {
  const path = join(folder, "huge");
  await writeFile(path, "");
  await truncate(path, 2 ** 40);
  expect(await readSource(path)).toEqual({ kind: "too-large", bytes: 2 ** 40 });
});

test("text loses its byte order mark and nothing else", async () => {
  await writeFile(join(folder, "bom"), "\ufeffa\r\n\ufeffb");
  expect(await readSource(join(folder, "bom"))).toEqual({
    kind: "text",
    text: "a\r\n\ufeffb",
    highlight: true,
  });
});

test("any bytes are the text they encode, or not text", async () => {
  const path = join(folder, "any");
  await assertOnDisk(
    fc.asyncProperty(
      fc.oneof(
        fc.uint8Array({ maxLength: 50 }),
        fc.string({ unit: "binary" }).map((text) => Buffer.from(text)),
      ),
      async (bytes) => {
        await writeFile(path, bytes);
        const content = await readSource(path);
        const text = Buffer.from(bytes).toString();
        const isText =
          !bytes.includes(0) && Buffer.from(text).equals(Buffer.from(bytes));
        expect(content).toEqual(
          isText
            ? {
                kind: "text",
                text: text.replace(/^\ufeff/, ""),
                highlight: true,
              }
            : { kind: "not-text" },
        );
      },
    ),
  );
});

test.each([
  ["a folder", (path: string) => mkdir(path)],
  [
    "a pipe",
    async (path: string) =>
      void execFileSync("mkfifo", [path], { timeout: 10_000 }),
  ],
])("%s is refused at once, not read", async (_, make) => {
  const path = join(folder, "special");
  await make(path);
  await expect(readSource(path)).rejects.toMatchObject({
    category: "validation",
    message: expect.stringContaining(path),
  });
});

test("a socket is refused", async () => {
  // A socket's path has room for about 100 bytes.
  const path = await realpath("/tmp").then((tmp) =>
    join(tmp, `mental-${process.pid}.sock`),
  );
  const server = createServer().listen(path);
  await new Promise((resolve) => server.once("listening", resolve));
  onTestFinished(() => void server.close());
  await expect(readSource(path)).rejects.toMatchObject({
    category: "unavailable",
  });
});

test("a file that can't be opened says how to fix it", async () => {
  await put("secret");
  await chmod(join(folder, "secret"), 0);
  await expect(readSource(join(folder, "secret"))).rejects.toMatchObject({
    category: "unavailable",
    message: expect.stringMatching(/secret can't be read: .*EACCES.* Make /s),
  });
});

test("a file that fails while it is read is closed", async () => {
  await put("a.py");
  const file = await open(join(folder, "a.py"));
  vi.spyOn(file, "readFile").mockRejectedValue(systemError("EIO"));
  const closed = vi.spyOn(file, "close");
  vi.mocked(open).mockResolvedValueOnce(file);
  await expect(readSource(join(folder, "a.py"))).rejects.toMatchObject({
    category: "unavailable",
    message: expect.stringContaining("EIO"),
  });
  expect(closed).toHaveBeenCalled();
});

/** A watcher whose events the test sends itself. */
function sentByHand(checkMs = 60_000) {
  if (!vi.isFakeTimers()) {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
  }
  const source = Object.assign(new EventEmitter(), { close: vi.fn() });
  let listener: (event: string, name: string | null) => void = () => {};
  vi.mocked(fs.watch).mockImplementationOnce(((
    _path: string,
    _options: object,
    given: typeof listener,
  ) => {
    listener = given;
    return source;
  }) as never);
  const result = watched(folder, checkMs);
  return {
    ...result,
    source,
    send: (name: string | null) => listener("change", name),
  };
}

test("changes are gathered for 100 ms, sorted, each once", async () => {
  const { calls, send } = sentByHand();
  send("b");
  send("a");
  vi.advanceTimersByTime(99);
  send("e\u0301");
  send("b");
  expect(calls).toEqual([]);
  vi.advanceTimersByTime(1);
  expect(calls).toEqual([["a", "b", "\u00e9"]]);
  send("c");
  vi.advanceTimersByTime(100);
  expect(calls).toHaveLength(2);
  expect(calls[1]).toEqual(["c"]);
});

test("a change of a name that may not be UTF-8 is told of with its folder", () => {
  const { calls, send } = sentByHand();
  // As Linux and a Mac's older disks name such a file.
  const raw = ["a/w-\ufffd.py", "b/c/w-%80.py", "b/w-%FF/in.py"];
  const others = ["100%.py", "d/%7F", "d/%e9"];
  for (const name of [...raw, ...others, ".git/\ufffd"]) send(name);
  vi.advanceTimersByTime(100);
  expect(calls).toEqual([[...raw, ...others, "a", "b", "b/c"].sort()]);
  send("d\ufffd/w-\ufffd.py");
  vi.advanceTimersByTime(100);
  expect(calls[1]).toEqual(["", "d\ufffd/w-\ufffd.py"]);
});

test("a changed manifest in a folder named with `%E9` changes the libraries", () => {
  const { calls, send } = sentByHand();
  send("crates/a%E9/Cargo.toml");
  vi.advanceTimersByTime(100);
  expect(calls[0]?.some(changesLibraries)).toBe(true);
});

test("a deleted file named with `%E9` is told to rust-analyzer as deleted", async () => {
  await put("src/lib.rs");
  const { calls, send } = sentByHand();
  send("src/x%E9.rs");
  vi.advanceTimersByTime(100);
  const paths = calls[0]?.map((path) => join(folder, path)) ?? [];
  expect(await changesAt("rust", paths)).toContainEqual(
    gone(join(folder, "src/x%E9.rs")),
  );
});

test("Git's own files are no change", async () => {
  const { calls, send } = sentByHand();
  for (const name of [".git", ".git/index", "sub/.git/HEAD"]) send(name);
  vi.advanceTimersByTime(200);
  expect(calls).toEqual([]);
  send(".gitignore");
  vi.advanceTimersByTime(100);
  expect(calls).toEqual([[".gitignore"]]);
});

test("what mentalc writes is no change, but counts in a burst", async () => {
  const { calls, send } = sentByHand();
  for (const name of [".mental", ".mental/a", "sub/.mental/a"]) send(name);
  vi.advanceTimersByTime(200);
  expect(calls).toEqual([]);
  send(".mentalist");
  vi.advanceTimersByTime(100);
  expect(calls).toEqual([[".mentalist"]]);
  for (let sent = 0; sent < 101; sent += 1) send(".mental/model/a");
  vi.advanceTimersByTime(100);
  expect(calls).toEqual([[".mentalist"], [""]]);
});

test("a change the system gives no name for is one of the whole folder", async () => {
  const { calls, send } = sentByHand();
  send(null);
  vi.advanceTimersByTime(100);
  expect(calls).toEqual([[""]]);
});

test.each([
  [99, ["file"]],
  [100, ["file"]],
  [101, [""]],
])("%s changes at once are reported as %s", (count, reported) => {
  const { calls, send } = sentByHand();
  for (let sent = 0; sent < count; sent += 1) send("file");
  vi.advanceTimersByTime(100);
  expect(calls).toEqual([reported]);
});

test("a burst is followed by one more report, then by names again", () => {
  const { calls, send } = sentByHand();
  const burst = () => {
    for (let sent = 0; sent < 101; sent += 1) send(".git/objects/new");
  };
  burst();
  vi.advanceTimersByTime(100);
  expect(calls).toEqual([[""]]);
  vi.advanceTimersByTime(999);
  expect(calls).toEqual([[""]]);
  burst();
  vi.advanceTimersByTime(1);
  expect(calls).toEqual([[""], [""]]);
  vi.advanceTimersByTime(1_000);
  expect(calls).toEqual([[""], [""], [""]]);
  send("a");
  vi.advanceTimersByTime(100);
  expect(calls).toEqual([[""], [""], [""], ["a"]]);
});

test("a burst in one repository is reported for each", () => {
  const quiet = sentByHand();
  const busy = sentByHand();
  vi.advanceTimersByTime(100);
  quiet.calls.length = 0;
  for (let sent = 0; sent < 101; sent += 1) busy.send("file");
  vi.advanceTimersByTime(100);
  expect(quiet.calls).toEqual([[""]]);
});

test("a watcher that starts or stops makes the others report everything", () => {
  const first = sentByHand();
  awaitWatches();
  vi.advanceTimersByTime(100);
  expect(first.calls).toEqual([]);
  const second = sentByHand();
  awaitWatches();
  vi.advanceTimersByTime(100);
  expect(first.calls).toEqual([[""]]);
  expect(second.calls).toEqual([]);
  second.stop();
  vi.advanceTimersByTime(100);
  expect(first.calls).toEqual([[""], [""]]);
  expect(second.calls).toEqual([]);
});

test("watches are waited for once, together", () => {
  const first = sentByHand();
  const second = sentByHand();
  const later = { close: vi.fn() };
  vi.mocked(fs.watch).mockClear();
  vi.mocked(fs.watch).mockReturnValueOnce(later as never);
  awaitWatches();
  awaitWatches();
  expect(fs.watch).toHaveBeenCalledOnce();
  expect(later.close).toHaveBeenCalledOnce();
  for (const { ended } of [first, second]) {
    expect(ended).not.toHaveBeenCalled();
  }
});

test("watches that can't be waited for end, and the ones before report everything", () => {
  const before = sentByHand();
  awaitWatches();
  const unsure = [sentByHand(), sentByHand()];
  vi.mocked(fs.watch).mockImplementationOnce(() => {
    throw systemError("EMFILE");
  });
  awaitWatches();
  vi.advanceTimersByTime(100);
  for (const { ended, source } of unsure) {
    expect(ended).toHaveBeenCalledOnce();
    expect(ended.mock.calls[0]?.[0].message).toMatch(/EMFILE/);
    expect(source.close).toHaveBeenCalledOnce();
  }
  expect(before.ended).not.toHaveBeenCalled();
  expect(before.calls).toEqual([[""]]);
});

test("a watch that stopped before it was waited for is left out", () => {
  const { ended, stop } = sentByHand();
  stop();
  vi.mocked(fs.watch).mockClear();
  awaitWatches();
  expect(fs.watch).not.toHaveBeenCalled();
  expect(ended).not.toHaveBeenCalled();
});

test("a burst that ends with the last watcher doesn't count for the next", () => {
  const first = sentByHand();
  for (let sent = 0; sent < 101; sent += 1) first.send("a");
  first.stop();
  const { calls, send } = sentByHand();
  send("b");
  vi.advanceTimersByTime(100);
  expect(calls).toEqual([["b"]]);
});

test("a watcher the system ends says so once", async () => {
  const { calls, ended, send, source } = sentByHand();
  send("a");
  source.emit("error", systemError("EMFILE"));
  send("b");
  vi.advanceTimersByTime(200);
  source.emit("error", systemError("EMFILE"));
  expect(calls).toEqual([]);
  expect(source.close).toHaveBeenCalledOnce();
  expect(ended).toHaveBeenCalledOnce();
  expect(ended.mock.calls[0]?.[0]).toBeInstanceOf(Failure);
  expect(ended.mock.calls[0]?.[0].message).toMatch(/EMFILE/);
});

test("nothing is reported after the watcher is closed", async () => {
  const { calls, ended, stop } = watched(folder, 20);
  await put("a.py");
  stop();
  stop();
  await put("b.py");
  await rm(folder, { recursive: true });
  await pause(300);
  expect(calls).toEqual([]);
  expect(ended).not.toHaveBeenCalled();
});

test.each([
  ["deleted", () => rm(folder, { recursive: true })],
  ["moved", () => rename(folder, `${folder}-moved`)],
  [
    "replaced",
    async () => {
      await rename(folder, `${folder}-moved`);
      await mkdir(folder);
    },
  ],
])(
  "a repository %s while it is watched ends the watcher",
  async (_, change) => {
    const { ended } = watched(folder, 20);
    await change();
    await vi.waitFor(() => expect(ended).toHaveBeenCalled(), SYSTEM_WAIT);
    await pause(60);
    expect(ended).toHaveBeenCalledOnce();
    expect(ended.mock.calls[0]?.[0]).toMatchObject({
      category: "not-found",
      message: expect.stringContaining(folder),
    });
  },
);

test("a repository that can't be looked at ends the watcher", async () => {
  const { ended } = watched(folder, 20);
  vi.mocked(lstat).mockRejectedValueOnce(systemError("EIO"));
  await vi.waitFor(() => expect(ended).toHaveBeenCalled(), SYSTEM_WAIT);
  expect(ended.mock.calls[0]?.[0].message).toMatch(/EIO/);
});

/** Waits for a check of the folder, which stays open until it is settled. */
async function openCheck() {
  const checked = Promise.withResolvers<never>();
  vi.mocked(lstat).mockClear();
  vi.mocked(lstat).mockReturnValueOnce(checked.promise);
  await vi.waitFor(() => expect(lstat).toHaveBeenCalled(), SYSTEM_WAIT);
  return checked;
}

test("a folder that doesn't answer is checked again only once it does", async () => {
  const { ended } = watched(folder, 20);
  const checked = await openCheck();
  await pause(200);
  expect(lstat).toHaveBeenCalledTimes(1);
  checked.resolve((await stat(folder)) as never);
  await rm(folder, { recursive: true });
  await vi.waitFor(() => expect(ended).toHaveBeenCalled(), SYSTEM_WAIT);
});

test("a check still under way when the watcher is closed says nothing", async () => {
  const { ended, stop } = watched(folder, 20);
  const checked = await openCheck();
  stop();
  checked.reject(systemError("EIO"));
  await pause(20);
  expect(ended).not.toHaveBeenCalled();
});

test("a folder that can't be watched is a failure at once", () => {
  expect(() => watched(join(folder, "gone"))).toThrow(Failure);
});

test("only what is inside an allowed folder passes", async () => {
  await put("a.py", "real/b.py");
  await mkdir(`${folder}-2`);
  await writeFile(`${folder}-2/a.py`, "");
  await symlink(`${folder}-2`, join(folder, "leaves"));
  await symlink("real", join(folder, "stays"));
  await symlink("loop", join(folder, "loop"));
  const access = new Access();
  await expect(access.check(join(folder, "a.py"))).rejects.toMatchObject({
    category: "validation",
  });
  access.allow(folder);
  for (const [path, canonical] of [
    ["", ""],
    ["a.py", "a.py"],
    ["real/../a.py", "a.py"],
    ["stays/b.py", "real/b.py"],
    ["gone/../..gone/c.py", "..gone/c.py"],
    ["stays/gone.py", "real/gone.py"],
  ] as const) {
    expect(await access.check(join(folder, path))).toBe(
      join(folder, canonical),
    );
  }
  for (const path of [
    fixture.root,
    `${folder}/../work-2/a.py`,
    `${folder}-2/a.py`,
    join(folder, "leaves"),
    join(folder, "leaves/a.py"),
    join(folder, "leaves/gone.py"),
    "a.py",
    fixture.shared,
    "/",
  ]) {
    await expect(access.check(path)).rejects.toMatchObject({
      category: "validation",
      message: expect.stringContaining(path),
    });
  }
  await expect(access.check(join(folder, "loop"))).rejects.toMatchObject({
    category: "unavailable",
    message: expect.stringContaining("ELOOP"),
  });
});

test("no path made of parts leaves an allowed folder", async () => {
  await put("a/b");
  await symlink("..", join(folder, "a/up"));
  await symlink("../..", join(folder, "a/out"));
  const access = new Access();
  access.allow(folder);
  const part = fc.constantFrom("..", ".", "a", "b", "up", "out", "work", "x");
  await assertOnDisk(
    fc.asyncProperty(fc.array(part, { maxLength: 8 }), async (parts) => {
      const path = `${folder}/${parts.join("/")}`;
      const passed = await access.check(path).catch((error: unknown) => {
        expect(error).toMatchObject({ category: "validation" });
        return folder;
      });
      expect(`${passed}/`.startsWith(`${folder}/`)).toBe(true);
      expect(await realpath(passed).catch(() => passed)).toBe(passed);
    }),
    { examples: [[["work", "..", "a", "out"]]] },
  );
});

test("a missing folder on the way hides no link that leaves", async () => {
  await symlink(join(fixture.shared, "pyproject.toml"), join(folder, "link"));
  const access = new Access();
  access.allow(folder);
  await expect(access.check(`${folder}/missing/../link`)).rejects.toMatchObject(
    { category: "validation" },
  );
});

test.each(["dangling", "dangling/below"])(
  "a link that leads nowhere is refused: %s",
  async (path) => {
    await symlink(join(fixture.root, "later"), join(folder, "dangling"));
    const access = new Access();
    access.allow(folder);
    await expect(access.check(join(folder, path))).rejects.toMatchObject({
      category: "not-found",
      message: `${join(folder, "dangling")} is a symbolic link to something that doesn't exist, so there is nothing to open. Put back what it leads to, or correct the symbolic link.`,
    });
  },
);

test("an error in looking for a link isn't taken for none", async () => {
  const access = new Access();
  access.allow(folder);
  vi.mocked(lstat).mockRejectedValueOnce(systemError("EIO"));
  await expect(access.check(join(folder, "gone"))).rejects.toMatchObject({
    category: "unavailable",
    message: expect.stringMatching(
      /EIO.* Make every folder and symbolic link on its way one you can open/,
    ),
  });
});

test("a relative path is refused, also where it leads into an allowed folder", async () => {
  const access = new Access();
  access.allow(await realpath("."));
  await expect(access.check("package.json")).rejects.toMatchObject({
    category: "validation",
  });
});

test("a request reaches the files of its own repository only", async () => {
  await put("a.py");
  await symlink(fixture.shared, join(folder, "leaves"));
  const { ask, repository } = await opened(folder);
  const read = (path: string) => ask("files.read", { repository, path });
  const text = { kind: "text", text: "a.py\n", highlight: true };
  for (const path of ["a.py", join(folder, "a.py")]) {
    expect(await read(path)).toEqual({ ok: true, value: text });
  }
  expect(await read("gone.py")).toEqual({
    ok: true,
    value: { kind: "deleted" },
  });
  for (const path of [
    "../shared/pyproject.toml",
    "leaves/pyproject.toml",
    join(fixture.shared, "pyproject.toml"),
    "a.py\0",
    "a\ud800.py",
    "a\udc7f.py",
    "a\udd00.py",
    "",
  ]) {
    expect(await read(path)).toMatchObject({
      ok: false,
      error: { category: "validation" },
    });
  }
});

test.each(["files.list", "files.read"] as const)(
  "%s is refused when a volume doesn't answer, and works once it does",
  async (name) => {
    await put("a.py");
    const { ask, repository } = await opened(folder, 200);
    const params =
      name === "files.list" ? { repository } : { repository, path: "a.py" };
    const volume = Promise.withResolvers<string>();
    vi.mocked(realpath).mockReturnValueOnce(volume.promise);
    const refused = await ask(name, params);
    expect(refused).toMatchObject({
      ok: false,
      error: {
        category: "unavailable",
        message: expect.stringMatching(/longer than 0\.2 s.*try again/s),
      },
    });
    volume.resolve(folder);
    await vi.waitFor(
      async () => expect(await ask(name, params)).toMatchObject({ ok: true }),
      { timeout: 10_000 },
    );
  },
);

function fakeTimers() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => void vi.useRealTimers());
}

test("no timer is left after an answer", async () => {
  await put("a.py");
  const { ask, repository } = await opened(folder);
  fakeTimers();
  const answer = ask("files.read", { repository, path: "a.py" });
  expect(vi.getTimerCount()).toBe(1);
  expect(await answer).toMatchObject({ ok: true });
  expect(vi.getTimerCount()).toBe(0);
});

test("no timer is left after a list", async () => {
  fakeTimers();
  await list();
  expect(vi.getTimerCount()).toBe(0);
});

test("a request for files waits longer than a list does by itself", async () => {
  await put("a.py");
  const { ask, repository } = await opened(folder);
  fakeTimers();
  const refused = ask("files.list", { repository });
  vi.advanceTimersByTime(LIST_LIMIT_MS);
  expect(vi.getTimerCount()).toBe(1);
  vi.runAllTimers();
  expect(await refused).toMatchObject({
    ok: false,
    error: { category: "unavailable" },
  });
  vi.useRealTimers();
  expect(await ask("files.list", { repository })).toMatchObject({ ok: true });
});

/** Lists the files, and asks for a change at the moment they are followed. */
async function changedAsListed(
  { store, ask, repository }: Opened,
  change: () => Promise<unknown>,
) {
  const useRepository = store.withRepository.bind(store);
  const changed = Promise.withResolvers<unknown>();
  vi.spyOn(store, "withRepository").mockImplementationOnce((id, use) =>
    useRepository(id, (found) => {
      changed.resolve(change());
      return use(found);
    }),
  );
  const listed = await ask("files.list", { repository });
  return { listed, changed: await changed.promise };
}

test("a repository removed as its files are listed isn't watched", async () => {
  await put("a.py");
  const app = await opened(folder);
  const { ask, repository } = app;
  const { listed: before } = await changedAsListed(app, () =>
    ask("workspace.drop", { repository }),
  );
  const after = await ask("files.list", { repository });
  expect(before).toEqual({ ok: true, value: ["a.py"] });
  expect(after).toMatchObject({ ok: false, error: { category: "not-found" } });
  expect(foldersFollowed()).toEqual([]);
});

test("a workspace removed as its files are listed leaves no watch behind", async () => {
  await put("a.py");
  const app = await opened(folder);
  const { ask, repository, sent, store } = app;
  const [workspace] = (await store.list()).found;
  const beside = await store.add(String(workspace?.id), fixture.shared);
  await ask("files.list", { repository: beside.id });
  expect(foldersFollowed()).toEqual([fixture.shared]);
  const { listed, changed: removed } = await changedAsListed(app, () =>
    ask("workspace.remove", { workspace: workspace?.id }),
  );
  const [late, libraries] = await Promise.all([
    ask("files.list", { repository }),
    ask("libraries.list", { repository }),
  ]);
  expect(listed).toEqual({ ok: true, value: ["a.py"] });
  expect(removed).toEqual({ ok: true, value: undefined });
  const gone = { ok: false, error: { category: "not-found" } };
  expect([late, libraries]).toMatchObject([gone, gone]);
  expect(sent).toContainEqual({
    event: "workspace.changed",
    payload: { dropped: [repository, beside.id], located: [] },
  });
  expect(foldersFollowed()).toEqual([]);
});

test("each change to a workspace is told to the windows, and no refusal is", async () => {
  const { ask, repository, sent, store, pick } = await opened(folder);
  const workspace = String((await store.list()).found[0]?.id);
  const told = async (name: string, params: object) => {
    sent.length = 0;
    await ask(name, params);
    return sent;
  };
  const changed = (what: object = {}) => [
    {
      event: "workspace.changed",
      payload: { dropped: [], located: [], ...what },
    },
  ];
  expect(await told("workspace.create", { name: "Two" })).toEqual(changed());
  expect(await told("workspace.rename", { workspace, name: "One" })).toEqual(
    changed(),
  );
  expect(await told("workspace.open", { workspace })).toEqual(changed());
  expect(await told("workspace.switch", { workspace })).toEqual(changed());
  expect(await told("workspace.trust", { repository, path: folder })).toEqual(
    changed(),
  );
  expect(await told("workspace.locate", { repository })).toEqual(
    changed({ located: [repository] }),
  );
  expect(await told("workspace.add", { workspace })).toEqual([]);
  pick(null);
  expect(await told("workspace.locate", { repository })).toEqual([]);
  expect(await told("workspace.add", { workspace })).toEqual([]);
  pick(fixture.shared);
  expect(await told("workspace.add", { workspace })).toEqual(changed());
  expect(await told("workspace.drop", { repository })).toEqual(
    changed({ dropped: [repository] }),
  );
  expect(await told("workspace.drop", { repository })).toEqual([]);
  const gone = { workspace: repository, name: "Gone" };
  expect(await told("workspace.rename", gone)).toEqual([]);
  expect(await told("workspace.open", { workspace: repository })).toEqual([]);
  expect(await told("workspace.switch", { workspace: repository })).toEqual([]);
  expect(await told("workspace.remove", { workspace: repository })).toEqual([]);
  expect(await told("workspace.manage", {})).toEqual([]);
});

test("a repository listed again is watched once", async () => {
  const { ask, repository } = await opened(folder);
  vi.mocked(follow).mockClear();
  await ask("files.list", { repository });
  await ask("files.list", { repository });
  expect(vi.mocked(follow).mock.calls.map(([path]) => path)).toEqual([folder]);
});
