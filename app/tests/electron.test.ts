import { execFileSync, spawnSync } from "node:child_process";
import {
  chmod,
  cp,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, relative } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import type * as Electron from "electron";
import type { ElectronApplication, Page } from "playwright";
import { expect, onTestFinished, test, vi } from "vitest";
import { toolPath } from "../desktop/tools.ts";
import { ZOOM } from "../desktop/window-state.ts";
import { WorkspaceStore } from "../desktop/workspaces.ts";
import { makeFixture } from "./support/fixture.ts";
import { git, trackAndWrite } from "./support/git.ts";
import {
  closeLastWindow,
  endApp,
  endBySignal,
  endStuckApp,
  follow,
  killApp,
  LAUNCH_LIMIT_MS,
  launchApp,
  runToEnd,
} from "./support/launch.ts";
import { REAL_SYSTEM_MS, SYSTEM_WAIT } from "./support/limits.ts";
import { standIn } from "./support/stand-in.ts";
import { standInMentalc } from "./support/stand-in-mentalc.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

/** The data of an app whose workspace Services was open last. */
async function openServices() {
  const fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
  const dataFolder = join(fixture.root, "data");
  const store = new WorkspaceStore(dataFolder);
  const { id } = await store.create("Services");
  await store.open(id);
  return { fixture, dataFolder, store, id };
}

async function launchWithBothAdded() {
  const { fixture, dataFolder, store, id } = await openServices();
  await store.add(id, fixture.shared);
  await store.add(id, fixture.svcLive);
  return launchApp(dataFolder);
}

test("starts and shows the added folders", async () => {
  const app = await launchWithBothAdded();
  const window = await app.firstWindow();
  const names = window.getByRole("listitem").locator(".repository-name");
  await names.last().waitFor();
  expect(await names.allTextContents()).toEqual(["shared", "svc-live"]);
  expect(await window.evaluate(() => typeof process)).toBe("undefined");
  expect(await window.evaluate(policyAndTitleAfterInlineScript)).toEqual({
    policy:
      "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src blob:",
    title: "Mental",
  });
});

test("a menu item runs its command, and shares no shortcut", async () => {
  const { dataFolder } = await openServices();
  const app = await launchApp(dataFolder);
  const window = await app.firstWindow();
  await window.getByRole("button", { name: "Workspace: Services" }).waitFor();
  await vi.waitFor(async () => {
    const found = await app.evaluate(({ Menu }) => {
      const items = Menu.getApplicationMenu()?.items ?? [];
      const commands = items.find(({ label }) => label === "Commands");
      const search = commands?.submenu?.items.find(
        ({ label }) => label === "Search files",
      );
      search?.click();
      return search !== undefined;
    });
    expect(found).toBe(true);
  }, SYSTEM_WAIT);
  await window.getByRole("dialog", { name: "Search files" }).waitFor();

  const shortcuts = await app.evaluate(({ Menu }) => {
    const all = (menu: Electron.Menu | null | undefined): string[] =>
      menu?.items.flatMap(({ accelerator, submenu }) => [
        ...(accelerator ? [String(accelerator)] : []),
        ...all(submenu),
      ]) ?? [];
    return all(Menu.getApplicationMenu());
  });
  const onMac = shortcuts.map((shortcut) =>
    shortcut
      .replace(/CommandOrControl|CmdOrCtrl|Command/, "Cmd")
      .replace("Control", "Ctrl")
      .split("+")
      .sort()
      .join("+"),
  );
  expect(onMac).toContain(
    process.platform === "darwin" ? "Cmd+Ctrl+Left" : "-+Ctrl",
  );
  expect(onMac).toContain("A+Cmd");
  expect(onMac).toEqual([...new Set(onMac)]);
});

test("is named Mental, in its menu too", async () => {
  const fixture = await makeFixture();
  onTestFinished(() => fixture.remove());

  const app = await launchApp(join(fixture.root, "data"));
  await app.firstWindow();
  expect(await app.evaluate(({ app }) => app.getName())).toBe("Mental");
  const labels = await app.evaluate(({ Menu }) =>
    Menu.getApplicationMenu()?.items[0]?.submenu?.items.map(
      ({ label }) => label,
    ),
  );
  if (process.platform === "darwin") {
    expect(labels).toEqual(
      expect.arrayContaining(["About Mental", "Hide Mental", "Quit Mental"]),
    );
    const properties = join(app.process().spawnfile, "../../Info.plist");
    for (const name of ["CFBundleName", "CFBundleDisplayName"]) {
      const args = ["-extract", name, "raw", properties];
      expect(
        execFileSync("plutil", args, { encoding: "utf8", timeout: 10_000 }),
        "run `pnpm run postinstall` once in app/",
      ).toBe("Mental\n");
    }
  }
});

test("the page's top row leaves room for the window's own buttons", async () => {
  const { dataFolder } = await openServices();
  const app = await launchApp(dataFolder);
  const window = await app.firstWindow();
  const toggle = window.getByRole("button", { name: "Sidebar", exact: true });
  await toggle.click();
  const { x } = (await toggle.boundingBox()) ?? { x: 0 };
  if (process.platform === "darwin") {
    expect(x).toBeGreaterThan(66);
    expect(x).toBeLessThan(100);
  } else {
    expect(x).toBeLessThan(20);
  }
});

function policyAndTitleAfterInlineScript() {
  const policy = document.querySelector<HTMLMetaElement>(
    "meta[http-equiv='Content-Security-Policy']",
  )?.content;
  const script = document.createElement("script");
  script.textContent = "document.title = 'changed'";
  document.head.append(script);
  return { policy, title: document.title };
}

test("the page lists and reads files and hears of changes through the bridge", async () => {
  const { fixture, dataFolder, store, id } = await openServices();
  const { id: repository } = await store.add(id, fixture.shared);

  const app = await launchApp(dataFolder);
  const page = await app.firstWindow();
  const paths = await page.evaluate(async (repository) => {
    window.host.on("files.changed", (payload) => {
      if (payload.paths.includes("")) {
        document.body.dataset.heard = payload.repository;
      }
    });
    return window.host.request("files.list", { repository });
  }, repository);
  expect(paths).toEqual({
    ok: true,
    value: [
      "pyproject.toml",
      "src/shared/__init__.py",
      "src/shared/client.py",
      "src/shared/report.py",
      "uv.lock",
    ],
  });
  await page.evaluate(() => {
    delete document.body.dataset.heard;
  });
  await writeFile(join(fixture.shared, "uv.lock"), "changed\n");
  await app.evaluate(({ app }) => app.emit("browser-window-focus"));
  await page.waitForSelector(`body[data-heard="${repository}"]`);
  const read = await page.evaluate(
    (repository) =>
      window.host.request("files.read", { repository, path: "uv.lock" }),
    repository,
  );
  expect(read).toEqual({
    ok: true,
    value: { kind: "text", text: "changed\n", highlight: true },
  });

  await page.getByRole("button", { name: "shared", exact: true }).click();
  await page.getByRole("treeitem", { name: "uv.lock" }).click();
  await page.locator(".cm-line", { hasText: "changed" }).waitFor();
  const layout = await page
    .locator(".cm-scroller")
    .evaluate((scroller) => getComputedStyle(scroller).display);
  expect(layout, "the page's policy allows the source's styles").toBe("flex");
});

test("a name that isn't UTF-8 passes the bridge unchanged", async () => {
  const { fixture, dataFolder, store, id } = await openServices();
  git(fixture.shared, ["init", "-q"]);
  const name = Buffer.from("bad-\xe9.py", "latin1");
  const isHeld = await trackAndWrite(fixture.shared, name, "its text\n");
  const { id: repository } = await store.add(id, fixture.shared);

  const page = await (await launchApp(dataFolder)).firstWindow();
  const passed = await page.evaluate(async (repository) => {
    const listed = await window.host.request("files.list", { repository });
    const [path = ""] = listed.ok ? listed.value : [];
    const read = await window.host.request("files.read", { repository, path });
    return { isRaw: path === "bad-\udce9.py", read };
  }, repository);
  expect(passed).toMatchObject({
    isRaw: true,
    read: isHeld
      ? { ok: true, value: { text: "its text\n" } }
      : {
          error: { message: expect.stringMatching(/^bad-\\xE9\.py isn't on/) },
        },
  });
});

/** An app that shows the files of the only added repository, and these. */
async function launchWithShared(files: Record<string, string> = {}) {
  const { fixture, dataFolder, store, id } = await openServices();
  for (const [name, text] of Object.entries(files)) {
    await writeFile(join(fixture.shared, name), text);
  }
  await store.add(id, fixture.shared);
  const app = await launchApp(dataFolder);
  const page = await app.firstWindow();
  await page.getByRole("button", { name: "shared", exact: true }).click();
  await page.getByRole("treeitem", { name: "pyproject.toml" }).waitFor();
  return { app, page, dataFolder, quit: follow(app.process(), dataFolder) };
}

test("the built app runs its own ty for an open file, and ends it", async () => {
  const { app, page, quit } = await launchWithShared();
  expect(serversOf(app)).toEqual([]);
  await page.getByRole("treeitem", { name: "src/shared" }).click();
  await page.getByRole("treeitem", { name: "client.py" }).dblclick();
  await page.getByText("Python ready").waitFor();
  const servers = serversOf(app);
  expect(servers).toHaveLength(1);
  await endApp(app, quit);
  expect(() => process.kill(Number(servers[0]), 0)).toThrow("ESRCH");
});

test("shows a Markdown file as a page, and one too deep for it as source", async () => {
  const { app, page } = await launchWithShared({
    "GUIDE.md": "# The guide\n\n- [x] built\n\n<b>raw</b>\n",
    "deep.md": `${">".repeat(10_000)} deep`,
  });
  await page.getByRole("treeitem", { name: "GUIDE.md" }).click();
  await page.getByRole("heading", { name: "The guide", level: 1 }).waitFor();
  await page.getByRole("img", { name: "Done" }).waitFor();
  await page.getByText("<b>raw</b>").waitFor();
  await page.getByRole("document", { name: "Page of GUIDE.md" }).click();
  // As the menu does.
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]?.webContents.selectAll(),
  );
  await expect
    .poll(() => page.evaluate(() => String(getSelection())), SYSTEM_WAIT)
    .toBe("The guide\nbuilt\n\n<b>raw</b>");
  await page.getByRole("treeitem", { name: "deep.md" }).click();
  await page.getByText("couldn't be read as a page").waitFor();
  await page.getByRole("textbox").waitFor();
});

/** Tells what an address on this computer is asked for. */
async function listenForRequests() {
  const asked: string[] = [];
  const server = createServer(({ url }, answer) => {
    asked.push(String(url));
    answer.end();
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  onTestFinished(() => {
    server.close();
  });
  const { port } = server.address() as AddressInfo;
  return { asked, address: `http://127.0.0.1:${port}` };
}

test("shows the images of a page, and nothing in one runs or asks", async () => {
  const { asked, address } = await listenForRequests();
  const reached = (from: string) => `${address}/${from}`;
  const { app, page } = await launchWithShared({
    "GUIDE.md": "![Plan](plan.svg)\n\n[far](https://a.example/x)\n",
    "plan.svg": `<?xml-stylesheet href="${reached("sheet")}"?>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"
  width="40" height="20" onload="fetch('${reached("onload")}')">
  <script>
    document.documentElement.setAttribute("width", "80");
    fetch("${reached("script")}");
    parent.document.title = "changed";
  </script>
  <script href="${reached("outside-script")}"/>
  <style>@import "${reached("import")}"; rect { fill: url("${reached("fill")}") }</style>
  <image href="${reached("image")}" width="9" height="9"/>
  <image xlink:href="file:///etc/hosts" width="9" height="9"/>
  <use href="${reached("use")}#a"/>
  <foreignObject width="9" height="9">
    <iframe xmlns="http://www.w3.org/1999/xhtml" src="${reached("frame")}"/>
    <img xmlns="http://www.w3.org/1999/xhtml" src="${reached("html")}" alt=""/>
  </foreignObject>
  <rect width="40" height="20"/>
</svg>`,
  });
  await page.getByRole("treeitem", { name: "GUIDE.md" }).click();
  const image = page.getByRole("img", { name: "Plan" });
  await image.waitFor();
  const seen = await image.evaluate(async (element: HTMLImageElement) => {
    await element.decode();
    return [
      element.naturalWidth,
      element.naturalHeight,
      element.src.slice(0, 5),
    ];
  });
  expect(seen).toEqual([40, 20, "blob:"]);
  expect(await page.title()).toBe("Mental");

  // Only the page's own rules keep these from the server.
  await page.evaluate((outside) => {
    const image = new Image();
    image.src = outside;
    return new Promise((ended) => {
      image.onload = ended;
      image.onerror = ended;
    });
  }, reached("page"));
  await fetch(reached("test"));
  expect(asked).toEqual(["/test"]);

  const errors = follow(app.process(), "").errors;
  await page.getByRole("link", { name: "far" }).click();
  if (process.platform === "darwin") {
    await page.getByText("without showing a window").waitFor();
  } else {
    await expect
      .poll(errors, SYSTEM_WAIT)
      .toContain("opened https://a.example/x");
  }
  expect(app.windows()).toHaveLength(1);
});

test("R10 follows source across repositories", async () => {
  const app = await launchWithBothAdded();
  const page = await app.firstWindow();
  await page.getByRole("button", { name: "svc-live", exact: true }).click();
  await page.getByRole("treeitem", { name: "main.py" }).click();
  await page.getByText("Python ready").waitFor();
  const use = "client = Client()";
  await page.locator(".cm-line", { hasText: use }).click();
  for (const key of ["End", "ArrowLeft", "ArrowLeft", "ArrowLeft", "F12"]) {
    await page.keyboard.press(key);
  }
  await expect
    .poll(() => placeShown(page), SYSTEM_WAIT)
    .toEqual(["shared / src / shared / client.py", "class Client:"]);

  await page.keyboard.press("Control+-");
  await expect
    .poll(() => placeShown(page), SYSTEM_WAIT)
    .toEqual(["svc-live / main.py", use]);
});

/** The file that is open, as the page names it, and the line with the cursor. */
function placeShown(page: Page) {
  return page.evaluate(() => {
    const cursor = getSelection()?.anchorNode?.parentElement;
    return [
      document.querySelector(".trail")?.textContent,
      cursor?.closest(".cm-line")?.textContent,
    ];
  });
}

/** A copy of the built app, whose `mentalc` is a stand-in that waits. */
async function appWithMentalc(root: string) {
  const folder = join(root, "app");
  const built = join(import.meta.dirname, "..");
  for (const part of ["package.json", "dist/desktop", "dist/ui"]) {
    await cp(join(built, part), join(folder, part), { recursive: true });
  }
  const ty = toolPath("ty");
  await cp(ty, join(folder, relative(built, ty)));
  const programs = join(root, "target/debug");
  const child = join(programs, "child");
  const starts = await standIn(
    join(programs, "stubborn"),
    `trap '' HUP INT TERM\necho $$ > '${child}'\nwhile [ -d '${programs}' ]; do sleep 0.02; done`,
  );
  const { runs } = await standInMentalc(programs, { starts }, true);
  const childPid = async () => Number(await readFile(child, "utf8"));
  return { folder, runs, childPid };
}

test("leaves no process and a mark after quitting", async () => {
  const { fixture, dataFolder, store, id } = await openServices();
  await store.add(id, fixture.shared);
  const model = join(fixture.shared, ".mental/model");
  await mkdir(model, { recursive: true });
  await writeFile(join(model, "action.jsonl"), "{}\n");
  const { folder, runs, childPid } = await appWithMentalc(fixture.root);

  const app = await launchApp(dataFolder, { folder });
  const page = await app.firstWindow();
  await page.getByText(/^Model built outside the app on /).waitFor();
  await page.getByRole("button", { name: "shared", exact: true }).click();
  await page.getByRole("treeitem", { name: "src/shared" }).click();
  await page.getByRole("treeitem", { name: "client.py" }).dblclick();
  await page.getByText("Python ready").waitFor();
  await page.getByRole("button", { name: "Build the model of shared" }).click();
  await expect
    .poll(() => childPid().catch(() => 0), SYSTEM_WAIT)
    .toBeGreaterThan(1);
  const servers = serversOf(app).map(Number);
  expect(servers).toHaveLength(1);
  const builds = (await runs()).map(({ pid }) => pid);
  expect(builds).toHaveLength(1);
  await endApp(app, follow(app.process(), dataFolder));
  for (const pid of [...servers, ...builds, await childPid()]) {
    expect(() => process.kill(pid, 0)).toThrow("ESRCH");
  }

  const next = await launchApp(dataFolder, { folder });
  const status = (await next.firstWindow()).getByText(/^Model /);
  await status.first().waitFor();
  expect(await status.allTextContents()).toEqual(["Model may be incomplete"]);
  expect(await runs()).toHaveLength(1);
});

/** An app that follows a folder, and the process that watches it. */
async function launchFollowing() {
  const { app, quit } = await launchWithShared();
  const found = programsOf(app, "watch-process").map(Number);
  expect(found).toHaveLength(1);
  const watcher = found[0] as number;
  return { app, watcher, quit };
}

function isRunning(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

/** Holds a process as macOS does, until the test lets it go on. */
function hold(pid: number): () => void {
  process.kill(pid, "SIGSTOP");
  const letGo = () => void (isRunning(pid) && process.kill(pid, "SIGCONT"));
  onTestFinished(letGo);
  return letGo;
}

test("quitting ends the process that watches folders, also while it is held", async () => {
  for (const isHeld of [false, true]) {
    const { app, watcher, quit } = await launchFollowing();
    if (isHeld) hold(watcher);
    await endApp(app, quit);
    await expect.poll(() => isRunning(watcher), SYSTEM_WAIT).toBe(false);
  }
});

/** macOS can hold the process up to a minute before it hears of the crash. */
const CRASH_WAIT = { timeout: 60_000 };
const CRASH_TEST_MS = 2 * REAL_SYSTEM_MS;

test("the process that watches folders ends after a crash of the app", {
  timeout: CRASH_TEST_MS,
}, async () => {
  const { app, watcher } = await launchFollowing();
  await killApp(app);
  await expect.poll(() => isRunning(watcher), CRASH_WAIT).toBe(false);
});

test("a process held at a crash of the app ends once it is let go", {
  timeout: CRASH_TEST_MS,
}, async () => {
  const { app, watcher } = await launchFollowing();
  const letGo = hold(watcher);
  await killApp(app);
  expect(isRunning(watcher)).toBe(true);
  letGo();
  await expect.poll(() => isRunning(watcher), CRASH_WAIT).toBe(false);
});

const serversOf = (app: ElectronApplication) => programsOf(app, "/ty server$");

/** The process ids of the programs of this command that the app has started. */
function programsOf(app: ElectronApplication, command: string): string[] {
  const args = ["-P", String(app.process().pid), "-f", command];
  const { stdout, status, error } = spawnSync("pgrep", args, {
    encoding: "utf8",
    timeout: 10_000,
  });
  if (error) throw error;
  // It exits with 1 when there are none.
  expect([0, 1]).toContain(status);
  return stdout.split("\n").filter((line) => line !== "");
}

test("Manage Workspaces is a second window", async () => {
  const { fixture, dataFolder, store, id } = await openServices();
  await store.add(id, fixture.shared);
  await store.add(id, fixture.svcLive);
  await rm(fixture.shared, { recursive: true });
  await rm(fixture.svcLive, { recursive: true });

  const app = await launchApp(dataFolder);
  const main = await app.firstWindow();
  const mark = (name: string) =>
    main.getByRole("button", {
      name: `${name} is missing: locate it or remove it from the workspace`,
    });
  const opened = app.waitForEvent("window");
  await mark("shared").click();
  const manage = await opened;
  const focused = (name: string) =>
    manage.locator("li:focus", { hasText: `/${name} can't be found` });
  await focused("shared").waitFor();
  await mark("svc-live").click();
  await focused("svc-live").waitFor();
  expect(app.windows()).toHaveLength(2);
  const onOwnDisplay = process.platform === "linux";
  expect(await app.evaluate(shown)).toEqual({
    windows: [onOwnDisplay, onOwnDisplay],
    focused: onOwnDisplay ? expect.any(Boolean) : false,
    inDock: false,
  });

  await manage.getByRole("button", { name: "Rename", exact: true }).click();
  await manage.getByLabel("Rename the workspace").fill("Reports");
  await manage.getByRole("button", { name: "Save", exact: true }).click();
  await main.getByRole("button", { name: "Workspace: Reports" }).waitFor();

  const closed = main.waitForEvent("close");
  await manage.getByRole("button", { name: "Remove workspace" }).click();
  await manage
    .getByRole("dialog")
    .getByRole("button", { name: "Remove workspace" })
    .click();
  await closed;
  await manage.getByLabel("Name the workspace").waitFor();

  await manage.getByLabel("Name the workspace").fill("Tools");
  await manage.getByRole("button", { name: "Create workspace" }).click();
  const reopened = app.waitForEvent("window");
  await manage.getByRole("button", { name: "Open workspace" }).click();
  const switcher = { name: "Workspace: Tools" };
  await (await reopened).getByRole("button", switcher).waitFor();
  await expect.poll(() => app.windows(), SYSTEM_WAIT).toEqual([await reopened]);
});

function shown({ app, BrowserWindow }: typeof Electron) {
  return {
    windows: BrowserWindow.getAllWindows().map((window) => window.isVisible()),
    focused: BrowserWindow.getFocusedWindow() !== null,
    inDock: app.dock?.isVisible() ?? false,
  };
}

test("F27 closes a tab, not the window", async () => {
  const { app, page, dataFolder } = await launchWithShared();
  for (const name of ["pyproject.toml", "uv.lock"]) {
    await page.getByRole("treeitem", { name }).dblclick();
  }
  const tabs = page.getByRole("tab");
  await tabs.nth(1).waitFor();
  await app.evaluate(letMenuCloseUnfocusedWindow);

  await pressInApp(page, "W");
  await expect.poll(() => tabs.count(), SYSTEM_WAIT).toBe(1);
  await pressInApp(page, "W");
  await page.getByText("No file is open").waitFor();
  await pressInApp(page, "W");
  await pressInApp(page, "P");
  await page.getByRole("dialog", { name: "Search files" }).waitFor();
  await pressInApp(page, "W");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Workspace: Services" }).click();

  const opened = app.waitForEvent("window");
  await page.getByRole("menuitem", { name: "Manage workspaces…" }).click();
  const manage = await opened;
  await manage.getByRole("button", { name: "Rename", exact: true }).waitFor();
  const closed = manage.waitForEvent("close");
  await pressInApp(manage, "W");
  await closed;
  expect(app.windows()).toEqual([page]);

  const ended = app.waitForEvent("close");
  await pressInApp(page, "W", { withShift: true });
  await ended;

  const next = await (await launchApp(dataFolder)).firstWindow();
  await next.getByText("No file is open").waitFor();
  expect(await next.getByRole("tab").count()).toBe(0);
  expect(await next.getByRole("alert").allTextContents()).toEqual([""]);
});

/**
 * Presses a key with Cmd, or Ctrl on Linux, as the system gives it to the app:
 * the page has it first, and what the page leaves goes to the menu. The menu of
 * macOS takes a key made this way for the first item with its letter, whether
 * or not the item has Shift.
 */
async function pressInApp(
  page: Page,
  key: "P" | "W",
  { withShift = false } = {},
) {
  const text = key.toLowerCase();
  const session = await page.context().newCDPSession(page);
  await session.send("Input.dispatchKeyEvent", {
    type: "rawKeyDown",
    key: withShift ? key : text,
    text,
    unmodifiedText: text,
    code: `Key${key}`,
    windowsVirtualKeyCode: key.charCodeAt(0),
    nativeVirtualKeyCode: { P: 35, W: 13 }[key],
    modifiers: (process.platform === "darwin" ? 4 : 2) + (withShift ? 8 : 0),
  });
}

/**
 * An item that closes the window in front finds none in an app that shows no
 * window. The menus that the app sets get one that closes the newest window.
 */
function letMenuCloseUnfocusedWindow({ BrowserWindow, Menu }: typeof Electron) {
  const closeNewest = () =>
    BrowserWindow.getAllWindows()
      .sort((one, other) => one.id - other.id)
      .at(-1)
      ?.close();
  const copyOf = (menu: Electron.Menu): Electron.MenuItemConstructorOptions[] =>
    menu.items.map(({ role, submenu, ...item }) => ({
      type: item.type,
      label: item.label,
      visible: item.visible,
      enabled: item.enabled,
      accelerator: item.accelerator as string,
      click:
        String(role) === "close" ? closeNewest : (item.click as () => void),
      ...(submenu && { submenu: copyOf(submenu) }),
    }));
  const set = Menu.setApplicationMenu;
  Menu.setApplicationMenu = (menu) =>
    set(menu && Menu.buildFromTemplate(copyOf(menu)));
  Menu.setApplicationMenu(Menu.getApplicationMenu());
}

const PLACE = { x: 60, y: 70, width: 900, height: 700 };

/** What the user does to the window in front, as the system then tells it. */
async function moveAndZoom(app: ElectronApplication) {
  await app.evaluate(({ BrowserWindow, Menu }, place) => {
    BrowserWindow.getAllWindows()[0]?.setBounds(place);
    const items = Menu.getApplicationMenu()?.items ?? [];
    const zoomIn = items
      .flatMap(({ submenu }) => submenu?.items ?? [])
      .find(({ label }) => label === "Zoom In");
    zoomIn?.click();
    zoomIn?.click();
  }, PLACE);
}

const placeAndZoom = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().map((window) => ({
      place: window.getBounds(),
      zoom: window.webContents.getZoomLevel(),
    })),
  );

const stateIn = async (dataFolder: string) =>
  JSON.parse(
    await readFile(join(dataFolder, "main-window.json"), "utf8").catch(
      () => "null",
    ),
  );

const LEFT = { format: 1, bounds: PLACE, mode: "normal", zoomLevel: 1 };

test.each([
  ["at once by a quit", 0, (app: ElectronApplication) => app.close()],
  ["at once by SIGTERM", 0, endBySignal],
  ["at once by its last window", 0, closeLastWindow],
  ["two seconds later by a crash", 2_000, killApp],
])(
  "the size, place and zoom are back after an app ended %s",
  async (_, waitMs, end) => {
    const { dataFolder } = await openServices();
    const app = await launchApp(dataFolder);
    await app.firstWindow();
    await moveAndZoom(app);
    // On Linux the window system answers a move later.
    await expect
      .poll(async () => (await placeAndZoom(app))[0]?.place, SYSTEM_WAIT)
      .toEqual(PLACE);
    await wait(waitMs);
    await end(app);
    expect(await stateIn(dataFolder)).toEqual(LEFT);

    const again = await launchApp(dataFolder);
    const page = await again.firstWindow();
    await page.getByRole("button", { name: "Workspace: Services" }).waitFor();
    expect(await placeAndZoom(again)).toEqual([{ place: PLACE, zoom: 1 }]);
    await page.getByRole("button", { name: "Workspace: Services" }).click();
    const opened = again.waitForEvent("window");
    await page.getByRole("menuitem", { name: "Manage workspaces…" }).click();
    await (await opened)
      .getByRole("button", { name: "Rename", exact: true })
      .waitFor();
    expect((await placeAndZoom(again)).map(({ zoom }) => zoom)).toEqual([1, 1]);
  },
);

test("the zoom ends where Electron's does, in the mode in which Chromium keeps none", async () => {
  const { dataFolder } = await openServices();
  const app = await launchApp(dataFolder);
  await app.firstWindow();
  const levels = await app.evaluate(({ BrowserWindow }) => {
    const contents = BrowserWindow.getAllWindows()[0]?.webContents;
    return [-99, 99].map((level) => {
      contents?.setZoomLevel(level);
      return contents?.getZoomLevel();
    });
  });
  expect(levels[0]).toBeCloseTo(ZOOM.lowest, 10);
  expect(levels[1]).toBeCloseTo(ZOOM.highest, 10);
  expect(
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.webContents.getZoomMode(),
    ),
  ).toBe("isolated");
});

test("a second copy on the same data ends, and the first stays", async () => {
  const fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
  const dataFolder = join(fixture.root, "data");
  const app = await launchApp(dataFolder);
  const window = await app.firstWindow();
  await runToEnd(dataFolder, 0);
  // Had that one released the first one's lock, the next would stay.
  await runToEnd(dataFolder, 0);
  expect(app.windows()).toEqual([window]);
  expect(await window.title()).toBe("Manage Workspaces");
});

test("an app that quits leaves no lock on its data", async () => {
  const { dataFolder } = await openServices();
  const app = await launchApp(dataFolder);
  const locks = async () =>
    (await readdir(dataFolder)).filter((name) => name.startsWith("Singleton"));
  expect(await locks()).toContain("SingletonLock");
  await endApp(app, follow(app.process(), dataFolder));
  expect(await locks()).toEqual([]);
});

test("an app that can't start says why on stderr and fails", async () => {
  const fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
  const dataFolder = join(fixture.root, "data");
  // Electron's crash handler keeps its own files there, before the app starts.
  await mkdir(join(dataFolder, "Crashpad"), { recursive: true });
  await chmod(dataFolder, 0o500);
  onTestFinished(() => chmod(dataFolder, 0o700));
  const errors = await runToEnd(dataFolder, 1);
  expect(errors).toContain(
    `Mental can't start\nThe app's data folder ${dataFolder} can't be written`,
  );
});

test("an app that throws while it loads says why on stderr and fails", async () => {
  const fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
  const broken = join(fixture.root, "broken");
  await mkdir(broken);
  await writeFile(join(broken, "package.json"), '{ "main": "main.js" }');
  await writeFile(join(broken, "main.js"), 'throw new Error("half an edit");');
  const errors = await runToEnd(join(fixture.root, "data"), 1, broken);
  expect(errors).toContain("Error: half an edit");
});

test("an app whose disk never answers ends its own process", async () => {
  const fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
  const dataFolder = join(fixture.root, "data");
  const app = await launchApp(dataFolder);
  const pipe = join(fixture.root, "pipe");
  execFileSync("mkfifo", [pipe], { timeout: 10_000 });
  await app.evaluate((_, pipe) => {
    process.getBuiltinModule("node:fs").readFile(pipe, () => {});
  }, pipe);
  await endStuckApp(app, follow(app.process(), dataFolder), 10_000);
});

/**
 * Makes the app's next writes wait for the pipe, as a dead disk does. The app
 * then only logs its question, also on Linux, where it starts with windows.
 */
function holdWrites({ app }: typeof Electron, pipe: string) {
  app.commandLine.appendSwitch("windowless");
  const { promises } = process.getBuiltinModule("node:fs");
  const { writeFile } = promises;
  promises.writeFile = async (...given) => {
    Reflect.set(globalThis, "isWriteHeld", true);
    await promises.readFile(pipe);
    return writeFile(...given);
  };
  process.getBuiltinModule("node:module").syncBuiltinESMExports();
}

const isWriteHeld = () => Reflect.get(globalThis, "isWriteHeld");

test("a windowless app whose save is stuck says so, and quits once it is done", async () => {
  const fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
  const dataFolder = join(fixture.root, "data");
  const { id } = await new WorkspaceStore(dataFolder).create("Services");
  const app = await launchApp(dataFolder);
  const manage = await app.firstWindow();
  const pipe = join(fixture.root, "pipe");
  execFileSync("mkfifo", [pipe], { timeout: 10_000 });
  await app.evaluate(holdWrites, pipe);
  const quit = follow(app.process(), dataFolder);
  const file = join(dataFolder, "workspaces", `${id}.json`);
  const before = await readFile(file, "utf8");
  await manage.getByRole("button", { name: "Rename", exact: true }).click();
  await manage.getByLabel("Rename the workspace").fill("Clients");
  await manage.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => app.evaluate(isWriteHeld), SYSTEM_WAIT).toBe(true);
  const ended = endApp(app, quit);
  await expect
    .poll(() => quit.errors(), { timeout: 15_000 })
    .toContain(`Still being written:\n${file}`);
  expect(await readFile(file, "utf8")).toBe(before);
  await writeFile(pipe, "");
  await ended;
  expect(await readFile(file, "utf8")).toContain('"name": "Clients"');
});

const isLoading = ({ BrowserWindow }: typeof Electron) =>
  BrowserWindow.getAllWindows().some(({ webContents }) =>
    webContents.isLoading(),
  );

test("an app whose page never loads ends its own process", async () => {
  const { fixture, dataFolder } = await openServices();
  const copy = join(fixture.root, "app");
  for (const name of ["dist/desktop", "dist/ui", "package.json"]) {
    const from = join(import.meta.dirname, "..", name);
    await cp(from, join(copy, name), { recursive: true });
  }
  const page = join(copy, "dist/ui/index.html");
  await rm(page);
  execFileSync("mkfifo", [page], { timeout: 10_000 });
  const app = await launchApp(dataFolder, {
    folder: copy,
    hasWindow: (app) =>
      expect
        .poll(() => app.evaluate(isLoading), { timeout: LAUNCH_LIMIT_MS })
        .toBe(true),
  });
  await endStuckApp(app, follow(app.process(), dataFolder), 10_000);
});

/** Only five traces of failed apps are kept, so a passing test adds none. */
function keepNoTracesBeyond(folder: string): void {
  vi.stubEnv("TMPDIR", folder);
  onTestFinished(() => void vi.unstubAllEnvs());
}

test("an app that hangs is ended", async () => {
  const fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
  const dataFolder = join(fixture.root, "data");
  const app = await launchApp(dataFolder);
  const program = app.process();
  await app.evaluate(() => {
    setImmediate(() => {
      for (;;);
    });
  });
  keepNoTracesBeyond(fixture.root);
  const ended = endApp(app, follow(program, dataFolder), 2_000);
  const error: Error = await ended.catch((error) => error);
  expect(error.message).toContain("didn't quit");
  if (process.platform === "darwin") {
    expect(error.message).toContain(`kept as ${fixture.root}`);
  }
  expect(() => process.kill(program.pid as number, 0)).toThrow("ESRCH");
});
