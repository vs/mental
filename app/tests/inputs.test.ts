import {
  chmod,
  mkdir,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import * as fc from "fast-check";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { canChangeInputs, inputsOf } from "../desktop/builds/inputs.ts";
import { modelState } from "../desktop/builds/model.ts";
import { modelFiles } from "../desktop/builds/model-files.ts";
import {
  type BuildRecord,
  BuildRecords,
  type Inputs,
} from "../desktop/builds/record.ts";
import { type Fixture, makeFixture } from "./support/fixture.ts";
import { REAL_SYSTEM_MS } from "./support/limits.ts";
import { assertOnDisk } from "./support/on-disk.ts";
import { makeWorkspace } from "./support/python-workspace.ts";

vi.mock("node:fs/promises", { spy: true });

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

let fixture: Fixture;

beforeEach(async () => {
  fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
});

const inputs: Inputs = {
  files: { "/code/a.py": "3 100", "/code/uv.lock": "9 100" },
  packages: { "alib-1.0": "5 100" },
};
const other: Inputs = { ...inputs, packages: { "alib-1.1": "5 100" } };
const END = 2_000;

const record = (how: Partial<BuildRecord> = {}): BuildRecord => ({
  format: 1,
  startedAt: 1_000,
  endedAt: END,
  outcome: "finished",
  inputs,
  ...how,
});
const running = record({ outcome: "running", endedAt: null });

const canceled = record({ outcome: "canceled" });
const failed = record({ outcome: "failed" });
const unread = record({ inputs: null });
const states: {
  name: string;
  last: BuildRecord | null;
  now?: Inputs | null;
  builtAt: number | null;
  state: string;
}[] = [
  { name: "no records", last: record(), builtAt: null, state: "none" },
  { name: "no records or build", last: null, builtAt: null, state: "none" },
  {
    name: "no records after a cancel",
    last: canceled,
    builtAt: null,
    state: "none",
  },
  {
    name: "no records in a build",
    last: running,
    builtAt: null,
    state: "none",
  },
  { name: "equal inputs", last: record(), builtAt: END - 1, state: "current" },
  {
    name: "records as old as the end",
    last: record(),
    builtAt: END,
    state: "current",
  },
  {
    name: "other inputs",
    last: record(),
    now: other,
    builtAt: END - 1,
    state: "out-of-date",
  },
  {
    name: "inputs that can't be read now",
    last: record(),
    now: null,
    builtAt: END - 1,
    state: "out-of-date",
  },
  {
    name: "inputs that couldn't be read then",
    last: unread,
    builtAt: END - 1,
    state: "out-of-date",
  },
  {
    name: "inputs that never could be read",
    last: unread,
    now: null,
    builtAt: END - 1,
    state: "out-of-date",
  },
  {
    name: "a cancel",
    last: canceled,
    builtAt: END - 1,
    state: "may-be-incomplete",
  },
  {
    name: "a cancel and other inputs",
    last: canceled,
    now: other,
    builtAt: END - 1,
    state: "may-be-incomplete",
  },
  {
    name: "a failure and other inputs",
    last: failed,
    now: other,
    builtAt: END - 1,
    state: "may-be-incomplete",
  },
  {
    name: "a build that never ended, and other inputs",
    last: running,
    now: other,
    builtAt: END - 1,
    state: "may-be-incomplete",
  },
  {
    name: "a build that never ended, and newer records",
    last: running,
    builtAt: END + 9,
    state: "may-be-incomplete",
  },
  {
    name: "records newer than the end",
    last: record(),
    builtAt: END + 1,
    state: "built-outside",
  },
  {
    name: "records newer than a cancel",
    last: canceled,
    builtAt: END + 1,
    state: "built-outside",
  },
  {
    name: "records and no build",
    last: null,
    builtAt: END,
    state: "built-outside",
  },
];

test.each(states)(
  "the state of a model with $name is $state",
  ({ last, now = inputs, builtAt, state }) => {
    expect(modelState(last, now, { builtAt })).toBe(state);
  },
);

describe("the files of a model", () => {
  const model = () => join(fixture.shared, ".mental/model");
  const write = async (name: string, text: string, seconds: number) => {
    await mkdir(model(), { recursive: true });
    await writeFile(join(model(), name), text);
    await utimes(join(model(), name), seconds, seconds);
  };

  test("are as old as the newest of its records", async () => {
    await write("action.jsonl", "{}\n", 10);
    await write("state.jsonl", "", 20.5);
    await write("state.jsonl.partial", "{}\n", 30);
    expect(await modelFiles(fixture.shared)).toEqual({ builtAt: 20_500 });
  });

  test("without a record are no model", async () => {
    expect(await modelFiles(fixture.shared)).toEqual({ builtAt: null });
    await write("action.jsonl", "", 10);
    expect(await modelFiles(fixture.shared)).toEqual({ builtAt: null });
  });
});

const signal = () => new AbortController().signal;
const read = async (folder: string) =>
  (await inputsOf(folder, signal())).inputs;

describe("the inputs of a build", () => {
  test("are what mentalc reads, by size and time, and the packages", async () => {
    const at = (name: string) => join(fixture.svcLive, name);
    await mkdir(at("deep/__pycache__"), { recursive: true });
    await mkdir(at(".hidden"));
    for (const name of [
      "deep/more.py",
      "deep/more.pyi",
      "deep/pyproject.toml",
      "deep/notes.md",
      "deep/__pycache__/more.py",
      ".hidden/x.py",
      ".x.py",
      ".python-version",
      "README.md",
    ]) {
      await writeFile(at(name), "12345");
      await utimes(at(name), 1_000, 1_000);
    }
    const found = await read(fixture.svcLive);
    expect(Object.keys(found?.files ?? {}).sort()).toEqual(
      [
        ...[
          ".python-version",
          ".venv/pyvenv.cfg",
          "README.md",
          "deep/more.py",
          "deep/more.pyi",
          "deep/pyproject.toml",
          "main.py",
          "pyproject.toml",
          "uv.lock",
        ],
        ...["__init__.py", "client.py", "report.py"].map((name) =>
          join(fixture.shared, "src/shared", name),
        ),
      ].sort(),
    );
    expect(found?.files["README.md"]).toBe("5 1000000000000");
    expect(found?.packages).toEqual({
      "alib-1.2.0": expect.stringMatching(/^\d+ \d+$/),
      "blib-0.3.1": expect.stringMatching(/^\d+ \d+$/),
      "shared-1.0.0": expect.stringMatching(/^\d+ \d+$/),
    });
  });
});

describe("the inputs of a model", () => {
  test("have every file of a large project", async () => {
    const names = Array.from({ length: 1_001 }, (_, each) => `many${each}.py`);
    await Promise.all(
      names.map((name) => writeFile(join(fixture.shared, name), "")),
    );
    const { files } = (await read(fixture.shared)) as Inputs;
    expect(Object.keys(files)).toEqual(expect.arrayContaining(names));
  });

  test("tell files of one size apart by less than a microsecond", async () => {
    const path = join(fixture.shared, "src/shared/client.py");
    const before = await read(fixture.shared);
    await utimes(path, 1_000, 1_000.000_001);
    const first = await read(fixture.shared);
    await utimes(path, 1_000, 1_000.000_002);
    const second = await read(fixture.shared);
    expect(first).not.toEqual(before);
    expect(second).not.toEqual(first);
  });

  test("of a workspace's member have the files of its root", async () => {
    const { member } = await makeWorkspace(fixture.root);
    const found = await read(member);
    expect(Object.keys(found?.files ?? {}).sort()).toEqual([
      "../../.python-version",
      "../../.venv/pyvenv.cfg",
      "../../README.md",
      "../../pyproject.toml",
      "../../uv.lock",
      "one.py",
      "pyproject.toml",
    ]);
    expect(found?.packages).toEqual({ "late-1.0": "" });
  });
});

const SITE = "lib/python3.13/site-packages";

describe("the environment of a build's inputs", () => {
  const venv = (path: string) => join(fixture.svcLive, ".venv", path);

  /** What a change does to the inputs, by the state it gives the model. */
  async function afterChange(change: () => Promise<unknown>) {
    const before = await read(fixture.svcLive);
    await change();
    const after = await read(fixture.svcLive);
    return modelState(record({ inputs: before }), after, { builtAt: END });
  }

  test("counts when it is made after the build", async () => {
    await rename(venv(""), join(fixture.root, "kept"));
    const made = () => rename(join(fixture.root, "kept"), venv(""));
    expect(await afterChange(made)).toBe("out-of-date");
  });

  test("counts when it is made again with another Python", async () => {
    const config = "home = /none\nversion_info = 3.12.1\n";
    const change = () => writeFile(venv("pyvenv.cfg"), config);
    expect(await afterChange(change)).toBe("out-of-date");
  });

  test("counts when a package of one version is installed again", async () => {
    const record = venv(`${SITE}/alib-1.2.0.dist-info/RECORD`);
    const change = () => utimes(record, 1_000, 1_000);
    expect(await afterChange(change)).toBe("out-of-date");
  });

  test("stays the same without a change", async () => {
    expect(await afterChange(async () => {})).toBe("current");
  });
});

const inSite = (name: string) => join(fixture.svcLive, ".venv", SITE, name);
/** The files of `shared` that count as read by `svc-live`. */
async function inShared(): Promise<string[]> {
  const files = Object.keys((await read(fixture.svcLive))?.files ?? {});
  const { shared } = fixture;
  return files
    .filter((path) => path.startsWith(shared))
    .map((path) => relative(shared, path))
    .sort();
}
const inSource = ["__init__.py", "client.py", "report.py"].map(
  (name) => `src/shared/${name}`,
);

describe("a package that is installed in place", () => {
  test("counts with the folder that its .pth names", async () => {
    await writeFile(join(fixture.shared, "tests.py"), "");
    expect(await inShared()).toEqual(inSource);
  });

  test("counts by a .pth alone, whatever else is in there", async () => {
    await rm(inSite("shared-1.0.0.dist-info"), { recursive: true });
    const lines = [
      "# comment",
      "",
      "import sys; sys.path",
      "import\tsys",
      "/none",
      "a\0b",
      ".",
      "alib",
      `${relative(inSite(""), join(fixture.shared, "src"))}  \r`,
    ];
    await writeFile(inSite("_shared.pth"), lines.join("\n"));
    expect(await inShared()).toEqual(inSource);
    const { files } = (await read(fixture.svcLive)) as Inputs;
    expect(Object.keys(files).filter((path) => path.includes(SITE))).toEqual(
      [],
    );
  });

  test("counts as a whole if an import hook finds it", async () => {
    await writeFile(inSite("_shared.pth"), "import _shared_finder\n");
    expect(await inShared()).toEqual(["pyproject.toml", ...inSource]);
  });
});

/** A folder that opens again after the test. */
async function closed(path: string, mode = 0): Promise<void> {
  await chmod(path, mode);
  onTestFinished(() => chmod(path, 0o755));
}

test.each(["#", "import ", "import\t"])(
  "a line of a .pth that starts with %j names no folder",
  async (start) => {
    const other = join(fixture.root, "other");
    await mkdir(other);
    await writeFile(join(other, "other.py"), "");
    const line = `${start}/../${relative(inSite(""), other)}`;
    await writeFile(inSite("_other.pth"), line);
    const { folders } = await inputsOf(fixture.svcLive, signal());
    expect(folders).toContain(join(fixture.shared, "src"));
    expect(folders).not.toContain(other);
  },
);

function homeIs(folder: string): void {
  vi.stubEnv("HOME", folder);
  onTestFinished(() => void vi.unstubAllEnvs());
}

describe("a folder in place outside the project", () => {
  test("counts as far as it can be read", async () => {
    const inner = join(fixture.shared, "src/shared/inner");
    await mkdir(inner);
    await writeFile(join(inner, "more.py"), "");
    await closed(inner);
    expect(await inShared()).toEqual(inSource);
  });

  test("counts without the files whose size can't be read", async () => {
    const inner = join(fixture.shared, "src/shared/inner");
    await mkdir(inner);
    await writeFile(join(inner, "more.py"), "");
    await closed(inner, 0o444);
    expect(await inShared()).toEqual(inSource);
  });

  test.each(["", "src"])("doesn't count while %j is closed", async (name) => {
    await closed(join(fixture.shared, name));
    const { files } = (await read(fixture.svcLive)) as Inputs;
    expect(Object.keys(files)).toContain("main.py");
    expect(await inShared()).toEqual([]);
  });

  test("isn't walked if the project is in it", async () => {
    await writeFile(join(fixture.root, "around.py"), "");
    await writeFile(inSite("_root.pth"), `${fixture.root}\n`);
    const { inputs, folders } = await inputsOf(fixture.svcLive, signal());
    const files = Object.keys(inputs?.files ?? {});
    expect(files.filter((path) => path.endsWith("around.py"))).toEqual([]);
    expect(folders).not.toContain(fixture.root);
  });

  test.each(["users/me", "users"])(
    "isn't walked if it is %s, with the home folder",
    async (name) => {
      const home = join(fixture.root, "users/me");
      await mkdir(home, { recursive: true });
      await writeFile(join(home, "mine.py"), "");
      homeIs(home);
      const wide = join(fixture.root, name);
      await writeFile(inSite("_wide.pth"), `${wide}\n`);
      const { inputs, folders } = await inputsOf(fixture.svcLive, signal());
      const files = Object.keys(inputs?.files ?? {});
      expect(files).toContain("main.py");
      expect(files.filter((path) => path.endsWith("mine.py"))).toEqual([]);
      expect(folders).not.toContain(wide);
    },
  );
});

describe("a workspace's root that is installed in place", () => {
  const work = async () => {
    const made = await makeWorkspace(fixture.root);
    await made.installRoot();
    return made;
  };
  const filesOf = async (folder: string) =>
    Object.keys((await read(folder))?.files ?? {});

  test("counts for a member, whose own files count once", async () => {
    const { member } = await work();
    vi.mocked(stat).mockClear();
    const files = await filesOf(member);
    expect(files).toContain("../../root.py");
    expect(files.filter((path) => path.endsWith("one.py"))).toEqual(["one.py"]);
    const looked = vi.mocked(stat).mock.calls.map(([path]) => path);
    const own = join(member, "one.py");
    expect(looked.filter((path) => path === own)).toHaveLength(1);
  });

  test("leaves the inputs unknown while a member's folder is closed", async () => {
    const { member } = await work();
    const inner = join(member, "inner");
    await mkdir(inner);
    await closed(inner);
    expect(await read(member)).toBeNull();
  });

  test.each(["", "packages"])(
    "isn't walked if the home folder is its %j",
    async (name) => {
      const { root, member } = await work();
      homeIs(join(root, name));
      const files = await filesOf(member);
      expect(files).toContain("one.py");
      expect(files).not.toContain("../../root.py");
    },
  );
});

describe("the folder of an installed package", () => {
  test("counts by the RECORD alone if it was copied", async () => {
    const direct = { url: pathToFileURL(fixture.shared).href, dir_info: {} };
    await writeFile(
      inSite("shared-1.0.0.dist-info/direct_url.json"),
      JSON.stringify(direct),
    );
    await rm(inSite("_shared.pth"));
    expect(await inShared()).toEqual([]);
  });

  test("counts once if it is the project", async () => {
    await writeFile(inSite("_own.pth"), `${fixture.svcLive}\n`);
    const { files } = (await read(fixture.svcLive)) as Inputs;
    const own = Object.keys(files).filter((path) => path.endsWith("main.py"));
    expect(own).toEqual(["main.py"]);
  });

  test("counts in a folder of the project that is hidden", async () => {
    const hidden = join(fixture.svcLive, ".venv/src/inner");
    await mkdir(hidden, { recursive: true });
    await writeFile(join(hidden, "inner.py"), "");
    await writeFile(inSite("_inner.pth"), `${hidden}\n`);
    const { files } = (await read(fixture.svcLive)) as Inputs;
    expect(Object.keys(files)).toContain(".venv/src/inner/inner.py");
  });
});

describe("inputs", () => {
  test("aren't known while a project file is broken", async () => {
    await writeFile(join(fixture.shared, "pyproject.toml"), "[project");
    expect(await read(fixture.shared)).toBeNull();
  });

  test("aren't known while a folder can't be read", async () => {
    const folder = join(fixture.shared, "src");
    await closed(folder);
    expect(await read(fixture.shared)).toBeNull();
  });

  test("aren't known while the way to a hidden folder in place is closed", async () => {
    const inner = join(fixture.svcLive, ".venv/src/inner");
    await mkdir(inner, { recursive: true });
    await writeFile(inSite("_inner.pth"), `${inner}\n`);
    await closed(join(fixture.svcLive, ".venv/src"));
    homeIs("/none");
    expect(await read(fixture.svcLive)).toBeNull();
  });

  test("have a link's target, and none for a broken link", async () => {
    const link = join(fixture.shared, "link.py");
    await symlink(join(fixture.root, "nothing"), link);
    expect((await read(fixture.shared))?.files).not.toHaveProperty(["link.py"]);
    await rm(link);
    await symlink(join(fixture.svcLive, "main.py"), link);
    expect((await read(fixture.shared))?.files).toHaveProperty(["link.py"]);
  });

  test("are read no further once nobody waits for them", async () => {
    const stopped = AbortSignal.abort(new Error("stopped"));
    await expect(inputsOf(fixture.shared, stopped)).rejects.toThrow("stopped");
  });
});

test("the folders of inputs are the project, its root and what is in place", async () => {
  const { folders } = await inputsOf(fixture.svcLive, signal());
  const source = join(fixture.shared, "src");
  expect(new Set(folders)).toEqual(new Set([fixture.svcLive, source]));
});

test.each([
  ["", true],
  ["/repo", true],
  ["/repo/one", true],
  ["/repo/one/main.py", true],
  ["/repo/one/deep/stub.pyi", true],
  ["/repo/one/deep/pyproject.toml", true],
  ["/repo/one/deep", true],
  ["/repo/one/uv.lock", true],
  ["/repo/one/README.md", true],
  ["/repo/one/readme.md", true],
  ["/repo/one/v1.2", true],
  ["/repo/one/my.pkg", true],
  ["/repo/one/deep.er/my.pkg", true],
  ["/repo/one/.python-version", true],
  ["/repo/one/.venv", true],
  ["/repo/one/.venv/pyvenv.cfg", true],
  ["/repo/one/.venv/lib/site-packages/a-1.dist-info", true],
  ["/repo/one/.venv/lib/a/__pycache__/a.pyc", false],
  ["/repo/one/__pycache__/main.py", false],
  ["/repo/one/.cache/main.py", false],
  ["/repo/one/deep/.python-version", false],
  ["/repo/one/deep/README.md", false],
  ["/repo/one/notes.txt", false],
  ["/repo/one/logs/Today.LOG", false],
  ["/repo/one/data.db", false],
  ["/repo/one/data.db-journal", false],
  ["/repo/one/.my.pkg", false],
  ["/repo/other/main.py", false],
])("a change of %j can alter inputs: %s", (path, canAlter) => {
  expect(canChangeInputs(path || "/", ["/none", "/repo/one"])).toBe(canAlter);
});

const records = () => new BuildRecords(join(fixture.root, "data"));

/** Text that is a record in part, or nearly. */
const almostRecords = () => {
  const whole = JSON.stringify(record());
  const nearly = fc.record({
    format: fc.oneof(fc.constant(1), fc.integer()),
    startedAt: fc.oneof(fc.integer(), fc.string()),
    endedAt: fc.oneof(fc.integer(), fc.constant(null), fc.double()),
    outcome: fc.constantFrom(
      "running",
      "finished",
      "failed",
      "canceled",
      "lost",
    ),
    inputs: fc.oneof(fc.constant(inputs), fc.constant(null), fc.jsonValue()),
  });
  return fc.oneof(
    fc.string(),
    fc.json(),
    fc.nat(whole.length - 1).map((length) => whole.slice(0, length)),
    nearly.map((each) => JSON.stringify(each)),
  );
};

describe("the record of a build", () => {
  test("comes back as it was written, for its folder only", async () => {
    await records().write("/code/one", record());
    await records().write("/code/two", running);
    expect(await records().read("/code/one")).toEqual(record());
    expect(await records().read("/code/two")).toEqual(running);
    expect(await records().read("/code/three")).toBeNull();
    await records().write("/code/one", null);
    expect(await records().read("/code/one")).toBeNull();
    await records().write("/code/one", null);
  });

  test("is named by its folder", () => {
    expect(records().fileOf("/code/one")).toBe(
      join(
        fixture.root,
        "data/builds/db4d256fe0c832898c734dd8b34eac201b7f4dbf863edf9d2773242e6baabc28.json",
      ),
    );
  });

  test("of whatever its file holds is a whole one or none", async () => {
    await records().write("/code/one", record());
    const file = records().fileOf("/code/one");
    await assertOnDisk(
      fc.asyncProperty(almostRecords(), async (text) => {
        await writeFile(file, text);
        const read = await records().read("/code/one");
        if (read !== null) expect(read).toEqual(JSON.parse(text));
        expect(() => modelState(read, inputs, { builtAt: END })).not.toThrow();
      }),
    );
  });

  test("that is cut or of another format counts as none", async () => {
    await records().write("/code/one", record());
    const file = records().fileOf("/code/one");
    const whole = JSON.stringify(record());
    for (let length = 0; length < whole.length; length += 1) {
      await writeFile(file, whole.slice(0, length));
      expect(await records().read("/code/one")).toBeNull();
    }
    await writeFile(file, JSON.stringify({ ...record(), format: 2 }));
    expect(await records().read("/code/one")).toBeNull();
  });
});

describe("a record", () => {
  test("that can't be opened counts as none", async () => {
    await records().write("/code/one", record());
    const file = records().fileOf("/code/one");
    await rename(file, `${file}.old`);
    await mkdir(file);
    expect(await records().read("/code/one")).toBeNull();
  });

  test("that can't be written says how to fix that", async () => {
    await writeFile(join(fixture.root, "data"), "");
    await expect(records().write("/code/one", record())).rejects.toThrow(
      /^The app can't record the build in .*\/data\/builds\/.*: .*then build the model again\.$/,
    );
  });
});
