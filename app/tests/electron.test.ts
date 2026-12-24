import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { WorkspaceStore } from "../desktop/workspaces.ts";
import { makeFixture } from "./support/fixture.ts";
import { endApp, launchApp, runSecondCopy } from "./support/launch.ts";

test("starts and shows the linked folders", async () => {
  const fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
  const dataFolder = join(fixture.root, "data");
  const store = new WorkspaceStore(dataFolder);
  const workspace = await store.create("Services");
  await store.link(workspace.id, fixture.shared);
  await store.link(workspace.id, fixture.svcLive);

  const app = await launchApp(dataFolder);
  const window = await app.firstWindow();
  const names = window.getByRole("listitem").locator(".repository-name");
  await names.last().waitFor();
  expect(await names.allTextContents()).toEqual(["shared", "svc-live"]);
  expect(await window.evaluate(() => typeof process)).toBe("undefined");
  expect(await window.evaluate(policyAndInlineScript)).toEqual({
    policy: "default-src 'self'; style-src 'self' 'unsafe-inline'",
    title: "Mental",
  });
}, 30_000);

/** Gives the page's policy, and its title after a script tries to change it. */
function policyAndInlineScript() {
  const policy = document.querySelector<HTMLMetaElement>(
    "meta[http-equiv='Content-Security-Policy']",
  )?.content;
  const script = document.createElement("script");
  script.textContent = "document.title = 'changed'";
  document.head.append(script);
  return { policy, title: document.title };
}

test("a second copy on the same data ends, and the first stays", async () => {
  const fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
  const dataFolder = join(fixture.root, "data");
  const app = await launchApp(dataFolder);
  const window = await app.firstWindow();
  expect(await runSecondCopy(app, dataFolder)).toBe(0);
  expect(app.windows()).toEqual([window]);
  expect(await window.title()).toBe("Mental");
}, 30_000);

test("an app that hangs is ended", async () => {
  const fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
  const app = await launchApp(join(fixture.root, "data"));
  const program = app.process();
  await app.evaluate(() => {
    setImmediate(() => {
      for (;;);
    });
  });
  await endApp(app, program);
  expect(() => process.kill(program.pid as number, 0)).toThrow("ESRCH");
}, 30_000);
