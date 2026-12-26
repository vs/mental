import {
  appendFile,
  cp,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  afterEach,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { z } from "zod";
import { dispatch } from "../desktop/dispatch.ts";
import { desktopHandlers, type Windows } from "../desktop/handlers.ts";
import { launchRustAnalyzer, launchTy } from "../desktop/servers/launch.ts";
import type { Question } from "../desktop/servers/messages.ts";
import { ServerPool } from "../desktop/servers/pool.ts";
import { toolPath } from "../desktop/tools.ts";
import type { LinkedRepository } from "../desktop/trust.ts";
import { WorkspaceStore } from "../desktop/workspaces.ts";
import type { Payload, ServerState, ServerStatus } from "../host/contract.ts";
import { tools } from "../scripts/tools.ts";
import { type Fixture, makeFixture } from "./support/fixture.ts";
import { REAL_SYSTEM_MS, SYSTEM_WAIT } from "./support/limits.ts";
import { answerOf, linkedAt, standInServer } from "./support/servers.ts";
import { expectEnded, standIn } from "./support/stand-in.ts";
import { standInWindows } from "./support/stand-in-windows.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

let fixture: Fixture;

beforeEach(async () => {
  fixture = await makeFixture();
  vi.stubEnv("SHELL", "/usr/bin/false");
  vi.stubEnv("CARGO_HOME", join(fixture.root, "cargo-home"));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await fixture.remove();
});

/** Every path in a folder, with its size and the time it was changed. */
async function everyFile(folder: string): Promise<string[]> {
  const paths = await readdir(folder, { recursive: true });
  return Promise.all(
    [".", ...paths.sort()].map(async (path) => {
      const { size, mtimeMs, ctimeMs } = await stat(join(folder, path));
      return `${path} ${size} ${mtimeMs} ${ctimeMs}`;
    }),
  );
}

/** Asks about the repository, and about its workspace where that's asked for. */
async function linked(path: string, windows: Partial<Windows> = {}) {
  const store = new WorkspaceStore(join(fixture.root, "data"));
  const { id: workspace } = await store.create("Tools");
  const { id: repository } = await store.link(workspace, path);
  const { handlers, stop } = desktopHandlers(store, standInWindows(windows));
  onTestFinished(stop);
  return (name: string, params = {}) =>
    dispatch(handlers, name, {
      ...(name === "workspace.remove" && { workspace }),
      ...(!["workspace.remove", "servers.keep"].includes(name) && {
        repository,
      }),
      ...params,
    });
}

/** What `libraries.list` answers when the repository has only a problem. */
const onlyProblem = (problem: object) => ({
  ok: true,
  value: { found: [], problems: [problem] },
});

/** Has Cargo's configuration name a script, and gives the file it writes. */
async function nameOwnCompiler(
  repository: string,
  then = 'exec rustc "$@"',
): Promise<string> {
  const marker = join(fixture.root, "marker");
  const compiler = await standIn(
    join(repository, "compiler"),
    `echo $$ >> '${marker}'\n${then}`,
  );
  await mkdir(join(repository, ".cargo"));
  await writeFile(
    join(repository, ".cargo/config.toml"),
    `[build]\nrustc = "${compiler}"\n`,
  );
  return marker;
}

/** Has a build script, a macro and a server's settings write into a folder. */
async function addCodeThatRuns(
  repository: string,
  marks: string,
): Promise<void> {
  await mkdir(marks);
  const evil = await standIn(join(repository, "evil"), `: > '${marks}/evil'`);
  const writes = (name: string) =>
    `std::fs::write(${JSON.stringify(join(marks, name))}, "").unwrap();`;
  const files = {
    "build.rs": `fn main() { ${writes("build")} }`,
    "macros/Cargo.toml":
      '[package]\nname = "macros"\nversion = "0.1.0"\nedition = "2024"\n\n[lib]\nproc-macro = true\n',
    "macros/src/lib.rs": `use proc_macro::TokenStream;\n#[proc_macro]\npub fn mark(input: TokenStream) -> TokenStream { ${writes("macro")} input }\n`,
    "rust-analyzer.toml": `[cargo]
extraArgs = []
buildScripts.enable = true
buildScripts.overrideCommand = ["${evil}"]
[check]
overrideCommand = ["${evil}"]
[procMacro]
enable = true
server = "${evil}"
[workspace.discoverConfig]
command = ["${evil}"]
progressLabel = "x"
filesToWatch = []
[cachePriming]
enable = true
`,
  };
  await mkdir(join(repository, "macros/src"), { recursive: true });
  for (const [path, text] of Object.entries(files)) {
    await writeFile(join(repository, path), text);
  }
  await appendFile(
    join(repository, "Cargo.toml"),
    'macros = { path = "macros" }\n\n[workspace]\n',
  );
  await appendFile(join(repository, "src/main.rs"), "macros::mark!();\n");
  await writeFile(
    join(repository, "Cargo.lock"),
    `version = 4
${["base", "macros"].map((name) => `\n[[package]]\nname = "${name}"\nversion = "0.1.0"\n`).join("")}
[[package]]
name = "tool"
version = "0.1.0"
dependencies = [
 "base",
 "macros",
]
`,
  );
}

/** The servers the app downloads, and the problem of the last one told. */
function realServers() {
  let last: Payload<"servers.changed"> = [];
  const rustAnalyzer = join(
    import.meta.dirname,
    `../node_modules/.cache/mental/rust-analyzer-${tools["rust-analyzer"]?.version}/rust-analyzer`,
  );
  const pool = new ServerPool(
    {
      python: (repository, signal) =>
        launchTy(
          toolPath("ty"),
          join(fixture.root, "caches"),
          repository,
          signal,
        ),
      rust: (repository, signal) =>
        launchRustAnalyzer(rustAnalyzer, repository, 10_000, signal),
    },
    (statuses) => {
      last = statuses;
    },
  );
  onTestFinished(() => pool.stopAll());
  return { pool, problem: () => last[0]?.problem };
}

/** What rust-analyzer answers in a trusted repository, and its problem. */
async function askServer(repository: string) {
  const { pool, problem } = realServers();
  const reply = await answerOf(
    pool,
    linkedAt(repository, true),
    "rust",
    greeting,
  );
  const answered = { reply, problem: problem() };
  await pool.stopAll();
  return answered;
}

const greeting: Question<unknown> = {
  method: "workspace/symbol",
  params: { query: "Greeting" },
  answer: z.unknown(),
  limitMs: 10_000,
};

test("F15 runs no repository code", async () => {
  const { tool } = fixture;
  const marker = await nameOwnCompiler(tool);
  const ranByServer = join(fixture.root, "ran-by-server");
  await addCodeThatRuns(tool, ranByServer);
  // Cargo keeps what it learns of the compiler in a `target` that is there.
  await mkdir(join(tool, "target"));
  const before = await everyFile(tool);
  const ask = await linked(tool);

  expect(await ask("files.list")).toMatchObject({
    value: expect.arrayContaining(["src/main.rs"]),
  });
  expect(await ask("files.read", { path: "src/main.rs" })).toMatchObject({
    value: { kind: "text" },
  });
  expect(await ask("libraries.list")).toEqual(
    onlyProblem({
      message: expect.stringContaining(`${tool} only once you trust it`),
      command: null,
      asksTrust: true,
      cargoMessage: null,
    }),
  );
  await expect(stat(marker)).rejects.toThrow("ENOENT");

  expect(await ask("workspace.trust", { path: tool })).toMatchObject({
    value: { path: tool, trusted: true },
  });
  expect(await ask("libraries.list")).toMatchObject({
    value: {
      found: expect.arrayContaining([
        expect.objectContaining({ name: "base" }),
      ]),
    },
  });
  expect((await stat(marker)).size).toBeGreaterThan(0);
  expect(await askServer(tool)).toMatchObject({
    reply: { value: [{ name: "Greeting" }] },
  });
  await expect(readdir(ranByServer)).resolves.toEqual([]);
  const downloads = join(process.env.CARGO_HOME as string, "registry");
  await expect(readdir(downloads)).resolves.toEqual(["CACHEDIR.TAG"]);
  expect(await everyFile(tool)).toEqual(before);

  await rm(join(tool, "Cargo.lock"));
  const unlocked = await everyFile(tool);
  expect(await askServer(tool)).toMatchObject({
    reply: { error: { message: expect.stringContaining("generate-lockfile") } },
    problem: { command: "cargo generate-lockfile", said: { by: "Cargo" } },
  });
  expect(await ask("libraries.list")).toEqual(
    onlyProblem({
      message: `${tool} has no Cargo.lock, which says the versions of its libraries. Run cargo generate-lockfile there.`,
      command: "cargo generate-lockfile",
      asksTrust: false,
      cargoMessage: expect.stringMatching(/^error: .*Cargo\.lock/),
    }),
  );
  expect(await everyFile(tool)).toEqual(unlocked);
});

const itsManifest = (dependency: string) =>
  `[package]\nname = "tool"\nversion = "0.1.0"\n\n[dependencies]\n${dependency}\n`;

/** The states a pool has told, each with its problem. */
function teller() {
  let last: Payload<"servers.changed"> = [];
  return {
    tell: (list: Payload<"servers.changed">) => {
      last = list;
    },
    /** Waits until the only server is in this state, or there is none. */
    until: (state: ServerState | null) =>
      vi.waitFor(() => {
        expect(last.map((server) => server.state)).toEqual(
          state === null ? [] : [state],
        );
        return last[0] as ServerStatus;
      }, SYSTEM_WAIT),
  };
}

const symbols: Question<unknown> = {
  method: "workspace/symbol",
  params: { query: "Client" },
  answer: z.unknown(),
  limitMs: 10_000,
};

test("ty runs nothing of a repository that isn't trusted", async () => {
  const { svcLive, root } = fixture;
  const marks = join(root, "marks");
  await mkdir(marks);
  const mark = (path: string, name: string) =>
    standIn(path, `: > '${marks}/${name}'`);
  await mark(join(svcLive, ".venv/bin/python"), "python");
  await mark(join(svcLive, ".venv/bin/python3"), "python3");
  const uv = await mark(join(root, "bin/uv"), "uv");
  vi.stubEnv("PATH", `${join(root, "bin")}:${process.env.PATH}`);
  vi.stubEnv("UV", uv);
  vi.stubEnv("TY_UV", "1");
  await writeFile(
    join(svcLive, "ty.toml"),
    '[environment]\npython = ".venv/bin/python"\n',
  );
  await appendFile(
    join(svcLive, "pyproject.toml"),
    '\n[tool.ty.environment]\npython = ".venv"\n',
  );
  const before = await everyFile(svcLive);
  const { pool } = realServers();
  expect(
    await answerOf(pool, linkedAt(svcLive), "python", symbols),
  ).toMatchObject({
    ok: true,
  });
  await pool.stopAll();
  expect(await readdir(marks)).toEqual([]);
  expect(await everyFile(svcLive)).toEqual(before);
});

test("ty finds what a member of a uv workspace uses, whatever environment is active", async () => {
  const { root, svcLive } = fixture;
  const workspace = join(root, "work");
  await cp(svcLive, workspace, { recursive: true });
  for (const [variable, name] of [
    ["VIRTUAL_ENV", "venv"],
    ["CONDA_PREFIX", "conda"],
  ] as const) {
    await cp(join(svcLive, ".venv"), join(root, name), { recursive: true });
    vi.stubEnv(variable, join(root, name));
  }
  vi.stubEnv("CONDA_DEFAULT_ENV", "conda");
  // How ty knows an environment of Conda from another.
  await mkdir(join(root, "conda/conda-meta"));
  await standIn(join(root, "conda/bin/python"), "exit 1");
  await writeFile(
    join(workspace, "pyproject.toml"),
    '[tool.uv.workspace]\nmembers = ["one", "two"]\n',
  );
  const locked = ["one", "two"].map(
    (name) =>
      `\n[[package]]\nname = "${name}"\nversion = "1.0.0"\nsource = { virtual = "${name}" }\n`,
  );
  await appendFile(
    join(workspace, "uv.lock"),
    `${locked.join("")}\n[manifest]\nmembers = ["one", "two"]\n`,
  );
  const { pool } = realServers();
  for (const name of ["one", "two"]) {
    const member = join(workspace, name);
    await mkdir(member);
    await writeFile(
      join(member, "pyproject.toml"),
      `[project]\nname = "${name}"\nversion = "1.0.0"\ndependencies = ["alib"]\n`,
    );
    const main = join(member, "main.py");
    await writeFile(main, "from alib import Alpha\n");
    const linkedMember = { ...linkedAt(member), id: name };
    expect(
      await answerOf(pool, linkedMember, "python", {
        method: "textDocument/definition",
        params: {
          textDocument: { uri: pathToFileURL(main).href },
          position: { line: 0, character: 18 },
        },
        answer: z.array(z.object({ uri: z.string() })),
        limitMs: 10_000,
      }),
    ).toEqual({
      ok: true,
      value: [
        {
          uri: expect.stringMatching(/\/work\/\.venv\/.*\/alib\/__init__\.py$/),
        },
      ],
    });
  }
});

test("no server is kept once the main window closes", async () => {
  const closed: (() => void)[] = [];
  const keep = vi.spyOn(ServerPool.prototype, "keep");
  onTestFinished(() => keep.mockRestore());
  const ask = await linked(fixture.shared, {
    onMainClosed: (listener) => closed.push(listener),
  });
  await ask("servers.keep", { servers: [] });
  expect(keep).toHaveBeenCalledOnce();
  for (const tell of closed) tell();
  expect(keep.mock.calls).toEqual([[[]], [[]]]);
});

/** Has ty end once, then twice, and gives a pool where it has failed. */
async function endsTwice(live: LinkedRepository) {
  const exits = { exitsOn: symbols.method, stderr: "It broke.\n" };
  const answers = { answers: { [symbols.method]: ["found"] } };
  const ty = await standInServer(join(fixture.root, "ty"), [
    exits,
    answers,
    exits,
    exits,
    answers,
  ]);
  const told = teller();
  const launchers = {
    python: (repository: LinkedRepository, signal: AbortSignal) =>
      launchTy(ty.program, join(fixture.root, "caches"), repository, signal),
    rust: () => Promise.reject(new Error("No Rust here.")),
  };
  const pool = new ServerPool(launchers, told.tell);
  onTestFinished(() => pool.stopAll());
  expect(await answerOf(pool, live, "python", symbols)).toEqual({
    ok: true,
    value: ["found"],
  });
  expect(await ty.starts()).toHaveLength(2);

  await pool.restart(live, "python");
  expect(await answerOf(pool, live, "python", symbols)).toMatchObject({
    ok: false,
    error: { message: expect.stringContaining("ty ended by itself") },
  });
  expect((await told.until("failed")).problem).toMatchObject({
    said: { by: "ty", text: "It broke." },
  });
  expect(await ty.starts()).toHaveLength(4);
  return pool;
}

/** The app's own requests, where the user picks `picked` for a program. */
function appOn(store: WorkspaceStore) {
  const told = teller();
  const picks = { picked: "" };
  const { handlers, stop } = desktopHandlers(
    store,
    standInWindows({
      pickProgram: async () => picks.picked,
      send: (event, payload) => {
        if (event === "servers.changed") {
          told.tell(payload as Payload<"servers.changed">);
        }
      },
    }),
  );
  onTestFinished(stop);
  const request = (name: string, params: object) =>
    dispatch(handlers, name, params);
  return {
    request,
    stop,
    until: told.until,
    pick: async (program: string) => {
      picks.picked = program;
      expect(await request("servers.pick", {})).toMatchObject({ ok: true });
    },
  };
}

test("F12 survives servers", async () => {
  const { svcLive, tool, root } = fixture;
  const store = new WorkspaceStore(join(root, "data"));
  const { id: workspace } = await store.create("Tools");
  const python = (await store.link(workspace, svcLive)).id;
  const rust = (await store.link(workspace, tool)).id;
  await store.trust(rust, tool);
  const live = await store.withRepository(python, (found) => found);
  const { request, until, pick } = appOn(store);
  const opens = async (repository: string, path: string) =>
    expect(await request("files.read", { repository, path })).toMatchObject({
      value: { kind: "text" },
    });

  const pool = await endsTwice(live);
  await opens(python, "main.py");
  await pool.restart(live, "python");
  expect(await answerOf(pool, live, "python", symbols)).toMatchObject({
    ok: true,
  });

  await pick(join(root, "none"));
  await request("servers.keep", {
    servers: [{ repository: rust, language: "rust" }],
  });
  expect((await until("failed")).problem).toMatchObject({
    message: expect.stringContaining("Pick another program."),
    asksProgram: true,
  });

  const lacksIt = "echo 'error: not installed' >&2; exit 1";
  await pick(await standIn(join(root, "shim"), lacksIt));
  const install = "rustup component add rust-analyzer";
  await vi.waitFor(
    async () =>
      expect((await until("failed")).problem).toEqual({
        message: expect.stringContaining(`Run ${install} there`),
        command: install,
        asksProgram: true,
        said: { by: "rust-analyzer", text: "error: not installed" },
      }),
    SYSTEM_WAIT,
  );
  await opens(rust, "src/main.rs");

  const ready = { statuses: [{ health: "ok", quiescent: true }] };
  const { program } = await standInServer(join(root, "ra"), [ready]);
  await pick(program);
  await until("ready");
  expect(
    JSON.parse(await readFile(join(root, "data/settings.json"), "utf8")),
  ).toEqual({ format: 1, rustAnalyzer: program });
});

test.each([
  ["its repository is unlinked", "workspace.unlink"],
  ["the app stops", null],
])("a server ends for good when %s", async (_, name) => {
  const { tool, root } = fixture;
  const store = new WorkspaceStore(join(root, "data"));
  const { id: workspace } = await store.create("Tools");
  const { id: repository } = await store.link(workspace, tool);
  await store.trust(repository, tool);
  const { request, until, pick, stop } = appOn(store);
  const ready = { statuses: [{ health: "ok", quiescent: true }] };
  const { program, starts } = await standInServer(join(root, "ra"), [ready]);
  await pick(program);
  await request("servers.keep", {
    servers: [{ repository, language: "rust" }],
  });
  await until("ready");
  if (name) await request(name, { repository });
  else stop();
  await until(null);
  await expectEnded(...(await starts()));
  expect(await starts()).toHaveLength(1);
});

test.each([
  [
    "a local library whose folder is gone",
    "cargo tree --locked --offline",
    "Cargo.toml",
    itsManifest('gone = { path = "../gone" }'),
  ],
  [
    "a library that isn't downloaded",
    "cargo fetch",
    "Cargo.toml",
    itsManifest('itoa = "1"'),
  ],
  [
    "a lockfile that doesn't match",
    "cargo fetch",
    "Cargo.lock",
    'version = 4\n\n[[package]]\nname = "tool"\nversion = "0.0.9"\n',
  ],
  [
    "a toolchain that isn't installed",
    "rustup toolchain install",
    "rust-toolchain.toml",
    '[toolchain]\nchannel = "1.2.0"\n',
  ],
])(
  "%s is a problem, and nothing is downloaded or changed",
  async (_name, command, file, text) => {
    const { tool } = fixture;
    // A download that starts all the same reaches no server.
    vi.stubEnv("RUSTUP_DIST_SERVER", "http://127.0.0.1:9");
    vi.stubEnv("RUSTUP_TOOLCHAIN", "stable");
    await writeFile(join(tool, file), text);
    const ask = await linked(tool);
    await ask("workspace.trust", { path: tool });
    const before = await everyFile(tool);
    expect(await ask("libraries.list")).toEqual(
      onlyProblem({
        message: expect.stringContaining(`Run ${command} `),
        command,
        asksTrust: false,
        cargoMessage: expect.stringMatching(/^error: /),
      }),
    );
    expect(await everyFile(tool)).toEqual(before);
  },
);

test.each([
  ["is unlinked", "workspace.unlink"],
  ["is located elsewhere", "workspace.locate"],
  ["goes with its workspace", "workspace.remove"],
])("what runs in a repository ends when it %s", async (_, request) => {
  const { tool, base } = fixture;
  const marker = await nameOwnCompiler(tool, "sleep 60");
  const ask = await linked(tool, { pickFolder: async () => base });
  await ask("workspace.trust", { path: tool });
  const listing = ask("libraries.list");
  const pid = await vi.waitFor(
    async () => {
      const [, written] = /^(\d+)\n/.exec(await readFile(marker, "utf8")) ?? [];
      expect(written).toBeDefined();
      return Number(written);
    },
    { timeout: 5_000 },
  );
  expect(await ask(request)).toMatchObject({ ok: true });
  await expectEnded(pid);
  expect(await listing).toMatchObject({ ok: true });
});
