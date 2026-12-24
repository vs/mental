import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { WorkspaceStore } from "../desktop/workspaces.ts";
import { makeFixture } from "./support/fixture.ts";
import { launchApp } from "./support/launch.ts";

test("starts and shows the linked folders", async () => {
  const fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
  const dataFolder = join(fixture.root, "data");
  const store = new WorkspaceStore(dataFolder);
  const workspace = await store.create("Services");
  await store.link(workspace.id, fixture.shared);
  await store.link(workspace.id, fixture.svcLive);

  const app = await launchApp(dataFolder);
  onTestFinished(() => app.close());
  const window = await app.firstWindow();
  const names = window.getByRole("listitem").locator(".repository-name");
  await names.last().waitFor();
  expect(await names.allTextContents()).toEqual(["shared", "svc-live"]);
  expect(await window.evaluate(() => typeof process)).toBe("undefined");
}, 30_000);
