import { type ChildProcess, fork } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { REAL_SYSTEM_MS, SYSTEM_WAIT } from "../support/limits.ts";
import { untilTold } from "../support/until-told.ts";
import { makeWork, type Opened } from "../support/work-folder.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

vi.mock("node:child_process", { spy: true });

/** The process that watches folders now, which is this test's own. */
function watchProcess(): ChildProcess {
  const started = vi.mocked(fork).mock.results.at(-1)?.value;
  if (!started?.pid) throw new Error("No process watches folders.");
  return started;
}

/** Waits until the app tells of a change that can be the one to `path`. */
const tells = (
  sent: Opened["sent"],
  repository: string,
  path: string,
  limit = SYSTEM_WAIT,
) =>
  vi.waitFor(() => {
    const paths = sent
      .filter(({ event }) => event === "files.changed")
      .map(({ payload }) => payload as { repository: string; paths: string[] })
      .filter((change) => change.repository === repository)
      .flatMap((change) => change.paths);
    expect(paths.some((each) => each === "" || each === path)).toBe(true);
  }, limit);

/** Links a folder that holds only `b.py`, and lists and opens it. */
async function linkAndRead(
  { ask, pick, store, workspace }: Opened,
  folder: string,
): Promise<string> {
  pick(folder);
  const link = await ask("workspace.link", { workspace });
  expect(link).toMatchObject({ ok: true });
  const linked = (await store.repositoriesOf(workspace)).find(
    ({ path }) => path === folder,
  );
  const repository = linked?.id as string;
  expect(await ask("files.list", { repository })).toEqual({
    ok: true,
    value: ["b.py"],
  });
  const read = await ask("files.read", { repository, path: "b.py" });
  expect(read).toMatchObject({ ok: true });
  return repository;
}

test("F19 follows changes apart", async () => {
  const work = await makeWork();
  const opened = await work.opened(work.folder);
  const { ask, repository, sent } = opened;
  await work.put("a.py");
  await ask("files.list", { repository });
  const other = join(work.fixture.root, "other");
  await mkdir(other);
  await writeFile(join(other, "b.py"), "one\n");

  const held = watchProcess();
  held.kill("SIGSTOP");
  sent.length = 0;
  const linked = await linkAndRead(opened, other);
  await work.put("late.py");
  await writeFile(join(other, "late.py"), "");
  held.kill("SIGCONT");
  await tells(sent, repository, "late.py");
  await tells(sent, linked, "late.py");

  sent.length = 0;
  held.kill("SIGKILL");
  await work.put("meanwhile.py");
  await tells(sent, repository, "meanwhile.py");
  await tells(sent, linked, "meanwhile.py");
  expect(watchProcess().pid).not.toBe(held.pid);

  watchProcess().kill("SIGKILL");
  await vi.waitFor(() => {
    const told = sent.filter(({ event }) => event === "files.unwatched");
    const error = {
      category: "unavailable",
      message: expect.stringMatching(/SIGKILL.*Open the repository/s),
    };
    expect(told.map(({ payload }) => payload)).toEqual([
      { repository, error },
      { repository: linked, error },
    ]);
  }, SYSTEM_WAIT);
  expect(await ask("files.list", { repository })).toMatchObject({ ok: true });
  sent.length = 0;
  await untilTold(
    () => work.put("again.py"),
    (limit) => tells(sent, repository, "again.py", limit),
  );
});

test("many repositories are followed at once", async () => {
  const work = await makeWork();
  const opened = await work.opened(work.folder);
  const { ask, sent, store, workspace } = opened;
  const folders = Array.from({ length: 30 }, (_, at) =>
    join(work.fixture.root, `many-${at}`),
  );
  const linked = await Promise.all(
    folders.map(async (folder) => {
      await mkdir(folder);
      return { folder, id: (await store.link(workspace, folder)).id };
    }),
  );
  vi.mocked(fork).mockClear();
  const lists = linked.map(({ id }) => ask("files.list", { repository: id }));
  for (const list of await Promise.all(lists)) {
    expect(list).toEqual({ ok: true, value: [] });
  }
  // The test before can have left one.
  expect(vi.mocked(fork).mock.calls.length).toBeLessThanOrEqual(1);
  sent.length = 0;
  await Promise.all(
    linked.map(({ folder, id }) =>
      untilTold(
        () => writeFile(join(folder, "new.py"), String(Math.random())),
        (limit) => tells(sent, id, "new.py", limit),
      ),
    ),
  );
  expect(sent.map(({ event }) => event)).not.toContain("files.unwatched");
});
