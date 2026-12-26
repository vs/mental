import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { inputsOf } from "../../desktop/builds/inputs.ts";
import { BuildRecords } from "../../desktop/builds/record.ts";
import { desktopHandlers } from "../../desktop/handlers.ts";
import { makeFixture } from "../support/fixture.ts";
import { REAL_SYSTEM_MS } from "../support/limits.ts";
import { linkFolders } from "../support/linked-folders.ts";
import { standInWindows } from "../support/stand-in-windows.ts";
import { untilTold } from "../support/until-told.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

test("a package that is installed puts the model out of date", async () => {
  const fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
  const project = fixture.svcLive;
  const model = join(project, ".mental/model");
  await mkdir(model, { recursive: true });
  await writeFile(join(model, "a.jsonl"), "{}\n");
  const now = Date.now();
  await new BuildRecords(join(fixture.root, "data")).write(project, {
    format: 1,
    startedAt: now,
    endedAt: now + 1_000,
    outcome: "finished",
    inputs: await inputsOf(project, new AbortController().signal),
  });
  const { store, workspace } = await linkFolders(fixture.root, [project]);
  const states: unknown[] = [];
  const { handlers, stop } = desktopHandlers(
    store,
    standInWindows({
      send: (event, payload) =>
        event === "model.changed" && states.push(payload),
    }),
    { mentalc: "/none" },
  );
  onTestFinished(stop);
  await handlers["links.list"]({ workspace });
  await handlers["model.read"]({ workspace });
  const current = { state: "current", path: project };
  await vi.waitFor(() => expect(states).toEqual([current]));

  const site = join(project, ".venv/lib/python3.13/site-packages");
  let installed = 0;
  await untilTold(
    async () => {
      installed += 1;
      await rm(join(site, `late-${installed - 1}.dist-info`), {
        recursive: true,
        force: true,
      });
      await mkdir(join(site, `late-${installed}.dist-info`));
    },
    (limit) =>
      vi.waitFor(
        () =>
          expect(states.at(-1)).toEqual({ ...current, state: "out-of-date" }),
        limit,
      ),
  );
});
