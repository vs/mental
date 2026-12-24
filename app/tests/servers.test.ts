import {
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import {
  afterEach,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { dispatch } from "../desktop/dispatch.ts";
import { desktopHandlers, type Windows } from "../desktop/handlers.ts";
import { WorkspaceStore } from "../desktop/workspaces.ts";
import { type Fixture, makeFixture } from "./support/fixture.ts";
import { REAL_SYSTEM_MS } from "./support/limits.ts";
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
      ...(name === "workspace.remove" ? { workspace } : { repository }),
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

test("F15 runs no repository code", async () => {
  const { tool } = fixture;
  const marker = await nameOwnCompiler(tool);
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
  expect(await everyFile(tool)).toEqual(before);

  await rm(join(tool, "Cargo.lock"));
  const unlocked = await everyFile(tool);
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
