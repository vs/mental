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
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import * as fc from "fast-check";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { Access } from "../desktop/access.ts";
import { dispatch } from "../desktop/dispatch.ts";
import { Failure } from "../desktop/failure.ts";
import { readSource } from "../desktop/files/read.ts";
import { LIST_LIMIT_MS, listFiles } from "../desktop/files/tree.ts";
import {
  awaitWatches,
  reportAllAsChanged,
  watchRepository,
} from "../desktop/files/watch.ts";
import { desktopHandlers } from "../desktop/handlers.ts";
import { run, userPath } from "../desktop/programs.ts";
import { WorkspaceStore } from "../desktop/workspaces.ts";
import { events, type Repository } from "../host/contract.ts";
import { type Fixture, makeFixture } from "./support/fixture.ts";
import { REAL_SYSTEM_MS } from "./support/limits.ts";
import { assertOnDisk } from "./support/on-disk.ts";
import { standIn } from "./support/stand-in.ts";
import { standInWindows } from "./support/stand-in-windows.ts";
import { untilTold } from "./support/until-told.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

vi.mock("node:fs", { spy: true });
vi.mock("node:fs/promises", { spy: true });
vi.mock("../desktop/programs.ts", { spy: true });

let fixture: Fixture;
let folder: string;

beforeEach(async () => {
  fixture = await makeFixture();
  onTestFinished(async () => {
    vi.unstubAllEnvs();
    await fixture.remove();
  });
  folder = join(fixture.root, "work");
  await mkdir(folder);
  // Neither the user's shell nor their Git settings decide a test.
  vi.stubEnv("SHELL", "/usr/bin/false");
  vi.stubEnv("HOME", fixture.root);
  vi.stubEnv("XDG_CONFIG_HOME", undefined);
});

function systemError(code: string): Error {
  return Object.assign(new Error(`${code}: injected`), { code });
}

function repositoryAt(path: string): Repository {
  return {
    id: "6f0f2f0e-55a5-4c0e-9a55-0f7e35a1c001",
    name: "work",
    path,
    languages: [],
    state: "present",
    trusted: false,
  };
}

function git(cwd: string, args: string[], input: string | Buffer = ""): string {
  const identity = ["-c", "user.name=Test", "-c", "user.email=test@localhost"];
  return execFileSync("git", [...identity, ...args], {
    cwd,
    input,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
    timeout: 30_000,
  });
}

async function put(...paths: string[]): Promise<void> {
  for (const path of paths) {
    await mkdir(dirname(join(folder, path)), { recursive: true });
    await writeFile(join(folder, path), `${path}\n`);
  }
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
    name: `${number}`,
    isDirectory: () => false,
  }));
  vi.mocked(readdir).mockResolvedValueOnce(files as never);
  expect(await list()).toHaveLength(150_000);
});

test("a linked folder that the repository around it ignores is walked", async () => {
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

test("a tracked name that isn't UTF-8 doesn't disturb the others", async () => {
  git(folder, ["init", "-q"]);
  await put("a.py");
  const blob = git(folder, ["hash-object", "-w", "a.py"]).trim();
  const entry = Buffer.concat([
    Buffer.from(`100644 ${blob}\tbad-`),
    Buffer.from([0xff]),
    Buffer.from(".py\n"),
  ]);
  git(folder, ["update-index", "--index-info"], entry);
  expect(await list()).toEqual(["a.py"]);
});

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

async function withGit(body: string): Promise<string> {
  const bin = join(fixture.root, "bin");
  await standIn(join(bin, "git"), body);
  const path = `${bin}:/usr/bin:/bin`;
  vi.mocked(userPath).mockResolvedValueOnce(path);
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

test("Git's own variables don't lead it elsewhere", async () => {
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
  vi.mocked(userPath).mockResolvedValueOnce(fixture.root);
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

test("the limit is one for all repositories in a list", async () => {
  const names = ["a", "b", "c", "d", "e", "f"];
  await put(...names.map((name) => `${name}/x`));
  const printed = names.map((name) => `${name}/\\0`).join("");
  await withGit(
    `if [ -d a ]; then printf '${printed}'; else sleep 0.1; printf 'x\\0'; fi`,
  );
  await expect(listFiles(repositoryAt(folder), 300)).rejects.toMatchObject({
    category: "unavailable",
    message: expect.stringMatching(/files of .*work took longer than 0\.3 s/),
  });
});

test("the limit also ends a walk", async () => {
  await put("part/a.py");
  const found = await readdir(folder, { withFileTypes: true });
  await withGit("echo 'fatal: not a git repository (or any parent)' >&2");
  vi.mocked(readdir).mockImplementationOnce((async () => {
    await pause(350);
    return found;
  }) as never);
  await expect(listFiles(repositoryAt(folder), 300)).rejects.toMatchObject({
    category: "unavailable",
    message: expect.stringContaining("0.3 s"),
  });
});

test("a list goes no further once what asked for it has ended", async () => {
  await put("part/a.py");
  await withGit("echo 'fatal: not a git repository (or any parent)' >&2");
  const request = new AbortController();
  vi.mocked(readdir).mockImplementationOnce((async () => {
    request.abort(new Error("It has ended."));
    return readdir(folder, { withFileTypes: true });
  }) as never);
  await expect(
    listFiles(repositoryAt(folder), LIST_LIMIT_MS, request.signal),
  ).rejects.toThrow("It has ended.");
});

test("the limit also ends the looks at what Git printed", async () => {
  await put("a.py");
  const found = await lstat(join(folder, "a.py"));
  await withGit("printf 'a.py\\0'");
  vi.mocked(lstat).mockImplementationOnce((async () => {
    await pause(350);
    return found;
  }) as never);
  await expect(listFiles(repositoryAt(folder), 300)).rejects.toMatchObject({
    category: "unavailable",
    message: expect.stringContaining("0.3 s"),
  });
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
  const found = await readdir(folder, { withFileTypes: true });
  vi.mocked(readdir).mockResolvedValueOnce(found as never);
  await rm(join(folder, "gone"), { recursive: true });
  expect(await list()).toEqual(["a.py"]);
});

async function sized(name: string, bytes: number): Promise<string> {
  const path = join(folder, name);
  await writeFile(path, Buffer.alloc(bytes, "a line of text\n"));
  return path;
}

interface Opened {
  store: WorkspaceStore;
  repository: string;
  sent: { event: string; payload: object }[];
  ask(name: string, params: object): Promise<unknown>;
  pick(path: string | null): void;
  stop(): void;
}

/** The desktop part with one linked repository, as the page reaches it. */
async function opened(path: string, limitMs?: number): Promise<Opened> {
  const store = new WorkspaceStore(join(fixture.root, "data"));
  const { id } = await store.create("Work");
  const linked = await store.link(id, path);
  let picked: string | null = path;
  const sent: Opened["sent"] = [];
  const { handlers, stop } = desktopHandlers(
    store,
    standInWindows({
      pickFolder: async () => picked,
      send: (event, payload) => {
        expect(events[event].safeParse(payload).error).toBeUndefined();
        sent.push({ event, payload });
      },
    }),
    { limitMs },
  );
  onTestFinished(stop);
  return {
    store,
    repository: linked.id,
    sent,
    ask: (name, params) => dispatch(handlers, name, params),
    pick: (next) => {
      picked = next;
    },
    stop,
  };
}

const hears =
  (sent: Opened["sent"], repository: string, path: string) =>
  (limit: { timeout: number }) =>
    vi.waitFor(
      () =>
        expect(sent).toContainEqual({
          event: "files.changed",
          payload: { repository, paths: expect.arrayContaining([path]) },
        }),
      limit,
    );

test("F13 follows and limits files", async () => {
  for (const [bytes, highlight] of [
    [1_999_999, true],
    [2_000_000, true],
    [2_000_001, false],
    [20_000_000, false],
  ] as const) {
    const content = await readSource(await sized("sized", bytes));
    if (content.kind !== "text") throw new Error(content.kind);
    expect(content.highlight).toBe(highlight);
    expect(content.text.length).toBe(bytes);
  }
  expect(await readSource(await sized("sized", 20_000_001))).toEqual({
    kind: "too-large",
    bytes: 20_000_001,
  });
  for (const bytes of [
    [0x61, 0, 0x62],
    [0x61, 0xff, 0x62],
  ]) {
    await writeFile(join(folder, "bytes"), Buffer.from(bytes));
    expect(await readSource(join(folder, "bytes"))).toEqual({
      kind: "not-text",
    });
  }
  for (const gone of ["gone", "bytes/below-a-file"]) {
    expect(await readSource(join(folder, gone))).toEqual({ kind: "deleted" });
  }

  await writeFile(join(folder, "open.py"), "one\n");
  const { ask, repository, sent } = await opened(folder);
  expect(await ask("files.list", { repository })).toEqual({
    ok: true,
    value: ["bytes", "open.py", "sized"],
  });
  const read = { repository, path: "open.py" };
  expect(await ask("files.read", read)).toEqual({
    ok: true,
    value: { kind: "text", text: "one\n", highlight: true },
  });
  sent.length = 0;
  await untilTold(
    () => writeFile(join(folder, "open.py"), "one\ntwo\n"),
    hears(sent, repository, "open.py"),
  );
  expect(await ask("files.read", read)).toEqual({
    ok: true,
    value: { kind: "text", text: "one\ntwo\n", highlight: true },
  });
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

function watched(path: string, checkMs?: number) {
  const calls: string[][] = [];
  const ended = vi.fn<(failure: Failure) => void>();
  const stop = watchRepository(
    path,
    (paths) => calls.push(paths),
    ended,
    checkMs,
  );
  onTestFinished(stop);
  const seen = (path: string) => (limit: { timeout: number }) =>
    vi.waitFor(() => expect(calls.flat()).toContainEqual(path), limit);
  return { calls, ended, stop, seen };
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("new, replaced and deleted files are reported by their paths", async () => {
  const toDelete = Array.from({ length: 20 }, (_, number) => `gone-${number}`);
  await put("a.py", ...toDelete);
  const { calls, seen, ended } = watched(folder);
  await untilTold(() => put("new/deep/b.py"), seen("new/deep/b.py"));

  await untilTold(async () => {
    await put("a.tmp");
    await rename(join(folder, "a.tmp"), join(folder, "a.py"));
  }, seen("a.py"));

  calls.length = 0;
  await untilTold(
    () => rm(join(folder, toDelete.pop() ?? "")),
    seen(expect.stringMatching(/^gone-/)),
  );
  expect(ended).not.toHaveBeenCalled();
});

/** A watcher whose events the test sends itself. */
function sentByHand(checkMs = 60_000) {
  if (!vi.isFakeTimers()) {
    vi.useFakeTimers();
    // Runs last, so the watchers that every one here stopped are closed.
    onTestFinished(() => {
      vi.advanceTimersByTime(100);
      vi.useRealTimers();
    });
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

test("everything can be reported as changed at any time", () => {
  reportAllAsChanged();
  const { calls } = sentByHand();
  reportAllAsChanged();
  vi.advanceTimersByTime(100);
  expect(calls).toEqual([[""]]);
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

test("watchers are closed one at a time, with other work between", () => {
  const watchers = [sentByHand(), sentByHand(), sentByHand()];
  const last = sentByHand();
  const order: string[] = [];
  for (const { source, stop } of watchers) {
    source.close.mockImplementation(() => {
      order.push("closed");
      setImmediate(() => order.push("other work"));
    });
    stop();
  }
  expect(order).toEqual([]);
  vi.advanceTimersByTime(200);
  const [closed, work] = ["closed", "other work"];
  expect(order).toEqual([closed, work, closed, work, closed, work]);
  expect(last.calls).toEqual([[""]]);
});

test("a burst that ends with the last watcher doesn't count for the next", () => {
  const first = sentByHand();
  for (let sent = 0; sent < 101; sent += 1) first.send("a");
  first.stop();
  const { calls, send } = sentByHand();
  send("b");
  vi.advanceTimersByTime(100);
  expect(calls).toEqual([["", "b"]]);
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
    await vi.waitFor(() => expect(ended).toHaveBeenCalled(), {
      timeout: 2_000,
    });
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
  await vi.waitFor(() => expect(ended).toHaveBeenCalled(), { timeout: 2_000 });
  expect(ended.mock.calls[0]?.[0].message).toMatch(/EIO/);
});

/** Waits for a check of the folder, which stays open until it is settled. */
async function openCheck() {
  const checked = Promise.withResolvers<never>();
  vi.mocked(lstat).mockClear();
  vi.mocked(lstat).mockReturnValueOnce(checked.promise);
  await vi.waitFor(() => expect(lstat).toHaveBeenCalled(), { timeout: 2_000 });
  return checked;
}

test("a folder that doesn't answer is checked again only once it does", async () => {
  const { ended } = watched(folder, 20);
  const checked = await openCheck();
  await pause(200);
  expect(lstat).toHaveBeenCalledTimes(1);
  checked.resolve((await stat(folder)) as never);
  await rm(folder, { recursive: true });
  await vi.waitFor(() => expect(ended).toHaveBeenCalled(), { timeout: 2_000 });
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
      message: expect.stringContaining(join(folder, "dangling")),
    });
  },
);

test("an error in looking for a link isn't taken for none", async () => {
  const access = new Access();
  access.allow(folder);
  vi.mocked(lstat).mockRejectedValueOnce(systemError("EIO"));
  await expect(access.check(join(folder, "gone"))).rejects.toMatchObject({
    category: "unavailable",
    message: expect.stringContaining("EIO"),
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

test("a linked repository stays allowed after a restart, and none after its unlink", async () => {
  await put("a.py");
  const { ask, repository, sent, stop, store } = await opened(folder);
  stop();
  const restarted = desktopHandlers(
    new WorkspaceStore(join(fixture.root, "data")),
    standInWindows({
      send: (event, payload) => sent.push({ event, payload }),
    }),
  );
  onTestFinished(restarted.stop);
  const asked = ["files.list", { repository }] as const;
  const read = ["files.read", { repository, path: "a.py" }] as const;
  for (const [name, params] of [asked, read]) {
    expect(await dispatch(restarted.handlers, name, params)).toMatchObject({
      ok: true,
    });
  }
  await untilTold(() => put("b.py"), hears(sent, repository, "b.py"));

  await dispatch(restarted.handlers, "workspace.unlink", { repository });
  expect((await store.list()).found[0]?.repositories).toEqual([]);
  for (const [name, params] of [asked, read]) {
    expect(await ask(name, params)).toMatchObject({
      ok: false,
      error: { category: "not-found" },
    });
  }
  sent.length = 0;
  await put("c.py");
  await pause(300);
  expect(sent).toEqual([]);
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

test("a repository unlinked as its files are listed isn't watched", async () => {
  await put("a.py");
  const app = await opened(folder);
  const { ask, repository, sent } = app;
  const { listed: before } = await changedAsListed(app, () =>
    ask("workspace.unlink", { repository }),
  );
  const after = await ask("files.list", { repository });
  expect(before).toEqual({ ok: true, value: ["a.py"] });
  expect(after).toMatchObject({ ok: false, error: { category: "not-found" } });
  sent.length = 0;
  await put("b.py");
  await pause(300);
  expect(sent).toEqual([]);
});

test("a workspace removed as its files are listed leaves no watch behind", async () => {
  await put("a.py");
  const app = await opened(folder);
  const { ask, repository, sent, store } = app;
  const [workspace] = (await store.list()).found;
  const beside = await store.link(String(workspace?.id), fixture.shared);
  await ask("files.list", { repository: beside.id });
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
    payload: { unlinked: [repository, beside.id], located: [] },
  });
  sent.length = 0;
  await put("b.py");
  await writeFile(join(fixture.shared, "b.py"), "");
  await pause(300);
  expect(sent).toEqual([]);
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
      payload: { unlinked: [], located: [], ...what },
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
  expect(await told("workspace.link", { workspace })).toEqual([]);
  pick(null);
  expect(await told("workspace.locate", { repository })).toEqual([]);
  expect(await told("workspace.link", { workspace })).toEqual([]);
  pick(fixture.shared);
  expect(await told("workspace.link", { workspace })).toEqual(changed());
  expect(await told("workspace.unlink", { repository })).toEqual(
    changed({ unlinked: [repository] }),
  );
  expect(await told("workspace.unlink", { repository })).toEqual([]);
  const gone = { workspace: repository, name: "Gone" };
  expect(await told("workspace.rename", gone)).toEqual([]);
  expect(await told("workspace.open", { workspace: repository })).toEqual([]);
  expect(await told("workspace.switch", { workspace: repository })).toEqual([]);
  expect(await told("workspace.remove", { workspace: repository })).toEqual([]);
  expect(await told("workspace.manage", {})).toEqual([]);
});

test("a repository that is located is followed in its new folder", async () => {
  await put("a.py");
  const { ask, repository, sent, pick } = await opened(folder);
  await ask("files.list", { repository });
  const moved = `${folder}-moved`;
  await rename(folder, moved);
  expect(await ask("files.list", { repository })).toMatchObject({
    ok: false,
    error: {
      category: "not-found",
      message: expect.stringMatching(/work.*Locate.*Manage Workspaces/s),
    },
  });
  pick(moved);
  await ask("workspace.locate", { repository });
  expect(await ask("files.list", { repository })).toEqual({
    ok: true,
    value: ["a.py"],
  });
  await untilTold(
    () => writeFile(join(moved, "b.py"), ""),
    hears(sent, repository, "b.py"),
  );
});

test("a repository listed again is watched once", async () => {
  const { ask, repository } = await opened(folder);
  vi.mocked(fs.watch).mockClear();
  await ask("files.list", { repository });
  await ask("files.list", { repository });
  const watching = vi.mocked(fs.watch).mock.calls.map(([path]) => path);
  expect(watching).toEqual([folder, "/"]);
});

test("a locate that is canceled leaves the repository followed", async () => {
  const { ask, repository, sent, pick } = await opened(folder);
  await ask("files.list", { repository });
  pick(null);
  await ask("workspace.locate", { repository });
  await untilTold(() => put("b.py"), hears(sent, repository, "b.py"));
});

test("the page hears why a repository is no longer followed, and can ask again", async () => {
  const { ask, repository, sent } = await opened(folder);
  const source = Promise.withResolvers<fs.FSWatcher>();
  const real = fs.watch;
  vi.mocked(fs.watch).mockImplementationOnce(((
    ...args: Parameters<typeof real>
  ) => {
    const watcher = real(...args);
    source.resolve(watcher);
    return watcher;
  }) as never);
  await ask("files.list", { repository });
  (await source.promise).emit("error", systemError("EMFILE"));
  expect(sent).toContainEqual({
    event: "files.unwatched",
    payload: {
      repository,
      error: {
        category: "unavailable",
        message: expect.stringContaining("EMFILE"),
      },
    },
  });
  await ask("files.list", { repository });
  await untilTold(() => put("b.py"), hears(sent, repository, "b.py"));
});
