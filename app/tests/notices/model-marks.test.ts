import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { makeFixture } from "../support/fixture.ts";
import { REAL_SYSTEM_MS, SYSTEM_WAIT } from "../support/limits.ts";
import { modelApp } from "../support/model-app.ts";
import { leaveBuild, recordsBelow } from "../support/recorded-build.ts";
import { untilTold } from "../support/until-told.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

test("a package that is installed puts the model out of date", async () => {
  const fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
  const project = fixture.svcLive;
  await leaveBuild(recordsBelow(fixture.root), project);
  const { heard, follow, read } = await modelApp(fixture.root, [project]);
  await follow();
  await read();
  const current = { state: "current", path: project };
  await vi.waitFor(() => expect(heard).toEqual([current]), SYSTEM_WAIT);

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
          expect(heard.at(-1)).toEqual({ ...current, state: "out-of-date" }),
        limit,
      ),
  );
});
