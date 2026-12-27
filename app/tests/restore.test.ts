import { readFile, rm, truncate, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import type { Page } from "playwright";
import { expect, onTestFinished, test, vi } from "vitest";
import { WorkspaceStore } from "../desktop/workspaces.ts";
import { makeFixture } from "./support/fixture.ts";
import { killApp, LAUNCH_LIMIT_MS, launchApp } from "./support/launch.ts";
import { REAL_SYSTEM_MS, SYSTEM_WAIT } from "./support/limits.ts";
import { standIn } from "./support/stand-in.ts";

const STARTS = 5;
const LINE = "line = 1000\n";
const LINES = 200;

/** What a start is compared with. */
interface Left {
  tabs: string[];
  shown: string;
  selected: string;
  scrolled: number;
}

test("F18 starts where the user left", {
  timeout: STARTS * LAUNCH_LIMIT_MS + REAL_SYSTEM_MS,
}, async () => {
  const { fixture, dataFolder, services, ranRust } = await twoWorkspaces();
  const state = join(dataFolder, "view-states", `${services}.json`);

  const left = await openAndQuit(dataFolder);
  const changed = await changeAndKill(dataFolder, left);

  const app = await launchApp(dataFolder);
  await expectSeen(await app.firstWindow(), changed);
  await app.close();

  await truncate(join(fixture.shared, "long.py"), 3 * LINE.length);
  await rm(join(fixture.shared, "gone.py"));
  await startWithFilesChanged(dataFolder);
  expect(JSON.parse(await readFile(state, "utf8")).tabs).toMatchObject([
    { path: "long.py", line: 3, column: 0, lasting: true },
    { path: "uv.lock", lasting: false },
  ]);

  await writeFile(state, "{");
  const page = await startWithDamagedState(dataFolder, state);
  expect(await ranRust()).toEqual([]);
  await page.getByRole("button", { name: "tool", exact: true }).click();
  await page.getByRole("button", { name: /^Libraries/ }).click();
  await page.getByRole("button", { name: "Trust tool" }).click();
  await expect.poll(ranRust, SYSTEM_WAIT).toContain("cargo");
});

async function openAndQuit(dataFolder: string): Promise<Left> {
  const app = await launchApp(dataFolder);
  const page = await app.firstWindow();
  await page.getByRole("button", { name: "tool", exact: true }).click();
  await page.getByRole("treeitem", { name: "src" }).click();
  await open(page, "main.rs");
  await switchTo(page, "Tools", "Services");
  await page.getByRole("button", { name: "shared", exact: true }).click();
  await open(page, "gone.py", { lasting: true });
  await open(page, "long.py", { lasting: true });
  await open(page, "uv.lock");
  await page.getByRole("tab", { name: "long.py" }).click();
  await scrollAndSelect(page, 1_500);
  const left = {
    tabs: ["gone.py", "long.py", "uv.lock, temporary"],
    shown: "long.py",
    selected: "line",
    scrolled: 1_500,
  };
  await expectSeen(page, left);
  await app.close();
  return left;
}

async function changeAndKill(dataFolder: string, left: Left): Promise<Left> {
  const app = await launchApp(dataFolder);
  const page = await app.firstWindow();
  await expectSeen(page, left);
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByRole("tab", { name: "uv.lock", selected: true }).waitFor();
  await page.getByRole("button", { name: "Forward", exact: true }).click();
  await expectSeen(page, left);
  await scrollAndSelect(page, 2_500);
  const changed = { ...left, scrolled: 2_500 };
  await expectSeen(page, changed);
  await wait(2_000);
  await killApp(app);
  return changed;
}

async function startWithFilesChanged(dataFolder: string) {
  const app = await launchApp(dataFolder);
  const page = await app.firstWindow();
  await page.getByText("gone.py was open here").waitFor();
  await expectSeen(page, {
    tabs: ["long.py", "uv.lock, temporary"],
    shown: "long.py",
    selected: "",
    scrolled: 0,
  });
  await switchTo(page, "Services", "Tools");
  await page.getByRole("tab", { name: "main.rs", selected: true }).waitFor();
  await page.getByText("fn main()").waitFor();
  await switchTo(page, "Tools", "Services");
  await app.close();
}

async function startWithDamagedState(dataFolder: string, state: string) {
  const app = await launchApp(dataFolder);
  const page = await app.firstWindow();
  await page.getByRole("alert").getByText(state).waitFor();
  await page.getByText("No file is open").waitFor();
  await switchTo(page, "Services", "Tools");
  await page.getByRole("tab", { name: "main.rs", selected: true }).waitFor();
  return page;
}

/** Tools, which was open last, has a Rust repository that isn't trusted. */
async function twoWorkspaces() {
  const fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
  await writeFile(join(fixture.shared, "gone.py"), LINE);
  await writeFile(join(fixture.shared, "long.py"), LINE.repeat(LINES));

  const bin = join(fixture.root, "bin");
  const ran = join(fixture.root, "ran");
  for (const program of ["cargo", "rustc", "rust-analyzer"]) {
    await standIn(join(bin, program), `echo ${program} >> '${ran}'; exit 1`);
  }
  vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH}`);
  onTestFinished(() => void vi.unstubAllEnvs());

  const dataFolder = join(fixture.root, "data");
  const store = new WorkspaceStore(dataFolder);
  const services = await store.create("Services");
  await store.add(services.id, fixture.shared);
  const tools = await store.create("Tools");
  await store.add(tools.id, fixture.tool);
  await store.open(tools.id);
  const ranRust = async () => {
    const text = await readFile(ran, "utf8").catch(() => "");
    return text.split("\n").filter((line) => line !== "");
  };
  return { fixture, dataFolder, services: services.id, ranRust };
}

async function switchTo(page: Page, from: string, to: string) {
  await page.getByRole("button", { name: `Workspace: ${from}` }).click();
  await page.getByRole("menuitemradio", { name: new RegExp(`^${to}`) }).click();
  await page.getByRole("button", { name: `Workspace: ${to}` }).waitFor();
}

async function open(page: Page, name: string, { lasting = false } = {}) {
  const file = page.getByRole("treeitem").filter({ hasText: name });
  await (lasting ? file.dblclick() : file.click());
  await page.getByRole("tab", { name, selected: true }).waitFor();
}

/** Selects the first word of a line that shows after the scroll. */
async function scrollAndSelect(page: Page, top: number) {
  const line = page.locator(".cm-line").filter({ hasText: "1000" });
  await line.first().waitFor();
  const scroller = page.locator(".cm-scroller");
  await scroller.evaluate((element, to) => {
    element.scrollTop = to;
  }, top);
  const middle = await vi.waitUntil(
    () => scroller.evaluate(startOfMiddleLine),
    SYSTEM_WAIT,
  );
  await page.mouse.dblclick(middle.x, middle.y);
}

/** Nothing before the lines are drawn that a scroll came to. */
function startOfMiddleLine(scroller: Element) {
  const { top, height } = scroller.getBoundingClientRect();
  const boxes = [...scroller.querySelectorAll(".cm-line")].map((line) =>
    line.getBoundingClientRect(),
  );
  const middle = boxes.find((box) => box.top > top + height / 2);
  return middle && { x: middle.left + 15, y: middle.top + middle.height / 2 };
}

const expectSeen = (page: Page, left: Left) =>
  expect.poll(() => seen(page), SYSTEM_WAIT).toEqual(left);

/** The source tells the browser its selection only while it has the focus. */
function seen(page: Page) {
  return page.evaluate(async () => {
    const source = document.querySelector<HTMLElement>(".cm-content");
    source?.focus({ preventScroll: true });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const tabs = [...document.querySelectorAll('[role="tab"]')];
    const nameOf = (tab: Element) =>
      tab.matches(".temporary")
        ? `${tab.textContent}, temporary`
        : `${tab.textContent}`;
    return {
      tabs: tabs.map(nameOf),
      shown: tabs.find((tab) => tab.ariaSelected === "true")?.textContent,
      selected: String(getSelection()),
      scrolled: document.querySelector(".cm-scroller")?.scrollTop,
    };
  });
}
