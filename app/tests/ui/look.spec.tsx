import { expect, onTestFinished, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { App } from "../../ui/app.tsx";
import {
  contrastOn,
  groundOf,
  reduceMotion,
  showIn,
  textsInSight,
} from "../support/contrast.ts";
import { recorded, recordedHost, services } from "../support/recorded-host.ts";
import { show } from "../support/show.ts";
import {
  button,
  type Disk,
  panel,
  row,
  showFiles,
  shownTab,
  tab,
} from "../support/shown-files.tsx";
import { workspaceList } from "../support/workspace-list.ts";

const disk: Disk = {
  "README.md": "",
  "pyproject.toml": "",
  "src/app/api.py": '# note\n@app.post("/")\ndef read(size: int = 1): ...\n',
  "src/app/db.py": "",
  "src/cli.py": "",
};
const repositories = page.getByRole("list", { name: "Repositories" });
const sidebar = button("Sidebar");

const at = (x: number, y: number) =>
  document.elementFromPoint(x, y) as HTMLElement;
const boxOf = (locator: { element(): Element }) =>
  locator.element().getBoundingClientRect();

/** Whether the window moves when it is dragged by this element. */
function drags(element: Element): boolean {
  const own = getComputedStyle(element).getPropertyValue("app-region");
  if (own === "drag" || own === "no-drag") return own === "drag";
  return element.parentElement !== null && drags(element.parentElement);
}

const opacityOf = (locator: { element(): Element }) =>
  getComputedStyle(locator.element()).opacity;

async function showOpenFiles() {
  await showFiles(disk);
  await row("src").click();
  await row("app").click();
  await row("api.py").dblClick();
  await row("cli.py").click();
  await tab("api.py").click();
  await expect.element(panel).toMatchTextContent("def read");
}

test("the top row is 40 px high, and drags the window but for its controls", async () => {
  await showOpenFiles();
  const bottomOfTopRow = (x: number) => {
    const isTop = (y: number) => drags(at(x, y));
    return Array.from({ length: 800 }, (_, y) => y).find((y) => !isTop(y));
  };
  const { right } = boxOf(page.getByRole("tab").last());
  expect([10, right + 100, 1270].map(bottomOfTopRow)).toEqual([40, 40, 40]);
  for (const control of [
    sidebar,
    page.getByRole("tab").first(),
    page.getByRole("tab").last(),
    button("Close api.py"),
  ]) {
    const { top, bottom, left, width } = boxOf(control);
    expect(top).toBeGreaterThanOrEqual(0);
    expect(bottom).toBeLessThanOrEqual(40);
    expect(drags(at(left + width / 2, (top + bottom) / 2))).toBe(false);
  }
});

test("the window's own buttons keep their room in the top row", async () => {
  await showFiles(disk);
  await row("README.md").click();
  document.documentElement.style.setProperty("--window-buttons", "80px");
  onTestFinished(() => {
    document.documentElement.style.removeProperty("--window-buttons");
  });
  expect(boxOf(sidebar).left).toBeGreaterThanOrEqual(80);
  await sidebar.click();
  expect(boxOf(sidebar).left).toBe(80);
  expect(boxOf(shownTab).left).toBeGreaterThan(boxOf(sidebar).right);
});

test("the sidebar collapses and comes back, by pointer and keyboard", async () => {
  await showOpenFiles();
  await expect.element(sidebar).toHaveAttribute("aria-expanded", "true");
  const { left } = boxOf(panel);
  expect(left).toBe(304);
  await sidebar.click();
  await expect.element(repositories).not.toBeInTheDocument();
  await expect.element(sidebar).toHaveAttribute("aria-expanded", "false");
  await expect.element(sidebar).toHaveFocus();
  expect(boxOf(panel)).toMatchObject({ left: 44, width: 1236 });
  await userEvent.keyboard("{Enter}");
  await expect.element(repositories).toBeVisible();
  await expect.element(sidebar).toHaveFocus();
  expect(boxOf(panel).left).toBe(left);
});

test("the shortcut keeps the focus, unless the sidebar takes it away", async () => {
  await showOpenFiles();
  const source = page.getByRole("textbox", { name: "Source of api.py" });
  source.element().focus();
  await userEvent.keyboard("{ControlOrMeta>}b{/ControlOrMeta}");
  await expect.element(repositories).not.toBeInTheDocument();
  await expect.element(source).toHaveFocus();
  await userEvent.keyboard("{ControlOrMeta>}b{/ControlOrMeta}");
  await expect.element(repositories).toBeVisible();
  await expect.element(source).toHaveFocus();
  await row("api.py").click();
  await expect.element(page.getByRole("tree")).toHaveFocus();
  await userEvent.keyboard("{ControlOrMeta>}b{/ControlOrMeta}");
  await expect.element(repositories).not.toBeInTheDocument();
  await expect.element(sidebar).toHaveFocus();
});

test.each([
  ["MacIntel", { metaKey: true }, "⌘"],
  ["Linux x86_64", { ctrlKey: true }, "Ctrl+"],
])("on %s the shortcuts are the system's own", async (platform, held, sign) => {
  const system = vi.spyOn(navigator, "platform", "get");
  system.mockReturnValue(platform);
  onTestFinished(() => system.mockRestore());
  show(<App host={recordedHost(recorded)} />);
  await expect.element(repositories).toBeVisible();
  const titles = [
    [sidebar, `Show or hide the sidebar (${sign}B)`],
    [button("Search files"), `Search files (${sign}P)`],
    [button("Search symbols"), `Search symbols (${sign}T)`],
  ] as const;
  for (const [control, title] of titles) {
    await expect.element(control).toHaveAttribute("title", title);
  }
  const press = (init: KeyboardEventInit) => {
    const event = new KeyboardEvent("keydown", { cancelable: true, ...init });
    dispatchEvent(event);
    return event.defaultPrevented;
  };
  const both = { metaKey: true, ctrlKey: true };
  const b = { keyCode: 66 };
  expect(press({ ...b, ...held, shiftKey: true })).toBe(false);
  expect(press({ ...b, ...held, altKey: true })).toBe(false);
  expect(press({ ...b, ...both })).toBe(false);
  expect(press(b)).toBe(false);
  expect(press({ keyCode: 67, ...held })).toBe(false);
  expect(press({ ...b, ...held, repeat: true })).toBe(true);
  await expect.element(repositories).toBeVisible();
  expect(press({ ...b, ...held })).toBe(true);
  await expect.element(repositories).not.toBeInTheDocument();
  for (const [keyCode, name] of [
    [80, "Search files"],
    [84, "Search symbols"],
  ] as const) {
    expect(press({ keyCode, ...held })).toBe(true);
    await expect.element(page.getByRole("dialog", { name })).toBeVisible();
  }
});

test("the keyboard goes from the sidebar to the tabs, and then to the page", async () => {
  await showOpenFiles();
  const inOrder = [
    button("Workspace: Services"),
    shownTab,
    button("Back"),
    button("Forward"),
    button("Find usages"),
    page.getByRole("textbox", { name: "Source of api.py" }),
  ];
  sidebar.element().focus();
  for (const name of [
    "Search files",
    "Search symbols",
    "Build model: shared",
    "Problems",
    "Show all commands",
    "shared",
    "Build the model of shared",
  ]) {
    await userEvent.tab();
    await expect.element(button(name)).toHaveFocus();
  }
  button("Workspace: Services").element().focus();
  for (const next of inOrder.slice(1)) {
    await userEvent.tab();
    await expect.element(next).toHaveFocus();
  }
  for (const before of inOrder.slice(0, -1).reverse()) {
    await userEvent.tab({ shift: true });
    await expect.element(before).toHaveFocus();
  }
});

test("the open tabs are a region that a screen reader can jump to", async () => {
  await showFiles({ "a.py": "" });
  const region = page.getByRole("region", { name: "Tabs" });
  await expect.element(row("a.py")).toBeVisible();
  await expect.element(region).not.toBeInTheDocument();
  await row("a.py").click();
  await expect
    .element(region.getByRole("tablist", { name: "Open files" }))
    .toBeVisible();
});

test("the actions keep their place below the corner, beside the sidebar", async () => {
  await showOpenFiles();
  const actions = page.getByRole("region", { name: "Actions" });
  const files = actions.getByRole("button", { name: "Search files" });
  const symbols = actions.getByRole("button", { name: "Search symbols" });
  const expectInPlace = () => {
    expect(boxOf(actions)).toMatchObject({ left: 0, top: 40, right: 44 });
    expect(boxOf(files)).toMatchObject({ left: 8, top: 50, width: 28 });
    expect(boxOf(symbols)).toMatchObject({ left: 8, top: 81, height: 26 });
  };
  expectInPlace();
  await sidebar.click();
  await expect.element(repositories).not.toBeInTheDocument();
  expectInPlace();
  expect(boxOf(sidebar).right).toBeLessThanOrEqual(boxOf(tab("api.py")).left);
});

test("a sidebar that comes back is as it was left", async () => {
  const names = Array.from({ length: 200 }, (_, index) => `f${index + 100}.py`);
  await showFiles(Object.fromEntries(names.map((name) => [name, ""])));
  await expect.element(row("f100.py")).toBeVisible();
  const trees = document.querySelector(".sidebar-trees") as HTMLElement;
  trees.scrollTop = 2_700;
  await expect.element(row("f205.py")).toBeInViewport();
  const { scrollTop } = trees;
  await sidebar.click();
  await expect.element(repositories).not.toBeInTheDocument();
  await sidebar.click();
  await expect.element(row("f205.py")).toBeInViewport();
  expect(trees.scrollTop).toBe(scrollTop);
});

test("closing the last tab beside a collapsed sidebar keeps a focus", async () => {
  await showFiles({ "a.py": "" });
  await row("a.py").click();
  await sidebar.click();
  await button("Close a.py").click();
  await expect.element(page.getByText("No file is open")).toBeVisible();
  await expect.element(sidebar).toHaveFocus();
});

test("with no workspace there is no sidebar to show", async () => {
  const asked: unknown[] = [];
  show(
    <App
      host={recordedHost({
        ...recorded,
        "workspace.list": () => workspaceList([services], [], null),
        "workspace.manage": (params) => {
          asked.push(params);
          return { ok: true, value: undefined };
        },
      })}
    />,
  );
  await button("Manage workspaces…").click();
  expect(asked).toEqual([{}]);
  await expect.element(sidebar).not.toBeInTheDocument();
  await userEvent.keyboard("{ControlOrMeta>}b{/ControlOrMeta}");
  await expect.element(page.getByText("No workspace is open")).toBeVisible();
});

test("the rows of the tree are 25 px high and 27 px apart", async () => {
  await showOpenFiles();
  const rows = page.getByRole("treeitem").elements();
  const boxes = rows.map((each) => each.getBoundingClientRect());
  expect(boxes).toHaveLength(7);
  expect(new Set(boxes.map(({ height }) => height))).toEqual(new Set([25]));
  const [first] = boxes as [DOMRect];
  expect(boxes.map(({ top }) => top - first.top)).toEqual(
    boxes.map((_, index) => index * 27),
  );
  const { left } = boxOf(row("src"));
  expect(boxOf(row("app")).left).toBe(left + 18);
  expect(boxOf(row("api.py")).left).toBe(left + 36);
  const { top, bottom, height } = boxOf(button("shared"));
  expect(height).toBe(25);
  expect(first.top - top).toBe(27);
  const libraries = boxOf(button("Libraries of shared"));
  expect(libraries.height).toBe(25);
  expect(libraries.top).toBe((boxes.at(-1) as DOMRect).top + 27);
  expect(bottom).toBeLessThan(first.top);
});

test("a long name in a deep folder is cut, and its start stays in sight", async () => {
  const folders = Array.from({ length: 20 }, (_, index) => `folder${index}`);
  const beside = folders.map(
    (_, index) => `${folders.slice(0, index + 1).join("/")}/a.py`,
  );
  const name = `${"long".repeat(20)}.py`;
  const deepest = `${folders.join("/")}/${name}`;
  await showFiles(Object.fromEntries([...beside, deepest].map((p) => [p, ""])));
  for (const folder of folders) await row(folder).click();
  const { left, right } = boxOf(row(name));
  const trees = document.querySelector(".sidebar-trees") as HTMLElement;
  expect(right - left).toBeGreaterThan(90);
  expect(right).toBeLessThanOrEqual(trees.getBoundingClientRect().right);
  expect(trees.scrollWidth).toBe(trees.clientWidth);
});

test("the open tab has the page's color, and the others the top row's", async () => {
  await showOpenFiles();
  const colorAt = (x: number, y: number) => {
    let element = at(x, y);
    const color = () => getComputedStyle(element).backgroundColor;
    while (color() === "rgba(0, 0, 0, 0)") {
      element = element.parentElement as HTMLElement;
    }
    return color();
  };
  const open = boxOf(tab("api.py"));
  const other = boxOf(tab("cli.py"));
  const colorOfPage = colorAt(640, 60);
  expect(colorAt(640, 600)).toBe(colorOfPage);
  expect(colorAt(open.left + 20, 20)).toBe(colorOfPage);
  expect(open.bottom).toBe(40);
  const colorOfRow = colorAt(1270, 20);
  expect(colorOfRow).not.toBe(colorOfPage);
  expect(colorAt(other.left + 20, 20)).toBe(colorOfRow);
  expect(colorAt(100, 700)).not.toBe(colorOfPage);
});

test("only the open tab's title is in the normal text", async () => {
  await showOpenFiles();
  const colorOfTab = (name: string) =>
    getComputedStyle(tab(name).element()).color;
  const { color } = getComputedStyle(document.documentElement);
  expect(colorOfTab("api.py")).toBe(color);
  expect(colorOfTab("cli.py")).not.toBe(color);
});

test("a button keeps its fill while its menu is open", async () => {
  await reduceMotion();
  await showFiles({});
  const switcher = button("Workspace: Services");
  const fill = () => getComputedStyle(switcher.element()).backgroundColor;
  const unused = fill();
  await switcher.click();
  const open = fill();
  expect(open).not.toBe(unused);
  await page.getByRole("menu").hover();
  expect(fill()).toBe(open);
});

test("tabs are narrower when they are many", async () => {
  const names = Array.from({ length: 9 }, (_, index) => `module_${index}.py`);
  await showFiles(Object.fromEntries(names.map((name) => [name, ""])));
  await row("module_0.py").dblClick();
  const width = () =>
    (page.getByRole("tab").first().element().parentElement as HTMLElement)
      .offsetWidth;
  expect(width()).toBe(190);
  for (const name of names) await row(name).dblClick();
  await expect.poll(() => page.getByRole("tab").elements()).toHaveLength(9);
  expect(width()).toBeLessThan(120);
});

test("a tab that says where its file is keeps its width among many", async () => {
  const names = Array.from({ length: 12 }, (_, index) => `module_${index}.py`);
  const disk = ["one/same.py", "two/same.py", ...names];
  await showFiles(Object.fromEntries(disk.map((path) => [path, ""])));
  await row("one").click();
  await row("two").click();
  for (const each of row("same.py").elements()) await userEvent.dblClick(each);
  const first = page.getByRole("tab").first();
  const { width } = boxOf(first);
  for (const name of names) await row(name).dblClick();
  await expect.poll(() => page.getByRole("tab").elements()).toHaveLength(14);
  expect(boxOf(first).width).toBe(width);
});

test("the selected tab and the one under the pointer show how to close them", async () => {
  await showOpenFiles();
  const closers = () =>
    ["api.py", "cli.py"].map((name) => opacityOf(button(`Close ${name}`)));
  await panel.hover();
  expect(closers()).toEqual(["1", "0"]);
  await tab("cli.py").hover();
  expect(closers()).toEqual(["1", "1"]);
  await panel.hover();
  tab("api.py").element().focus();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(tab("cli.py")).toHaveFocus();
  expect(closers()).toEqual(["0", "1"]);
});

test("the arrow of an open folder is turned", async () => {
  await reduceMotion();
  await showOpenFiles();
  const turn = (folder: Element) =>
    getComputedStyle(folder.querySelector(".chevron") as Element).transform;
  expect(turn(row("app").element())).toBe("matrix(0, 1, -1, 0, 0, 0)");
  await row("app").click();
  expect(turn(row("app").element())).toBe("none");
});

test("the header above a file says where it is", async () => {
  await showOpenFiles();
  const path = page.getByText("shared / src / app / api.py", { exact: true });
  await expect.element(path).toBeVisible();
  const { top, bottom } = boxOf(path);
  expect(top).toBeGreaterThanOrEqual(40);
  expect(bottom).toBeLessThanOrEqual(80);
});

test("interface and code use the system's fonts at 13 px", async () => {
  await showOpenFiles();
  const fontOf = (element: Element) => {
    const { fontFamily, fontSize, fontWeight, lineHeight } =
      getComputedStyle(element);
    return { fontFamily, fontSize, fontWeight, lineHeight };
  };
  for (const each of [row("api.py"), tab("api.py")]) {
    const { fontFamily, fontSize } = fontOf(each.element());
    expect(fontFamily).toMatch(/^system-ui,/);
    expect(fontSize).toBe("13px");
  }
  const line = document.querySelector(".cm-line") as Element;
  expect(fontOf(line)).toEqual({
    fontFamily: expect.stringMatching(/^ui-monospace, "SF Mono",/),
    fontSize: "13px",
    fontWeight: "400",
    lineHeight: "20.8px",
  });
  expect([...document.fonts]).toEqual([]);
});

test("a workspace with no folder says how to add one", async () => {
  const empty = { ...services, repositories: [] };
  show(
    <App
      host={recordedHost({
        ...recorded,
        "workspace.list": () => workspaceList([empty]),
      })}
    />,
  );
  const how = page.getByText(
    "Add a folder in Manage Workspaces to browse its files.",
  );
  await expect.element(how).toBeVisible();
  await sidebar.click();
  await expect.element(how).toBeVisible();
  await expect.element(button("Manage workspaces…")).toBeVisible();
  await expect
    .element(page.getByText(/^Choose a file/))
    .not.toBeInTheDocument();
});

test.each(["light", "dark"])(
  "text on a row or tab under the pointer or chosen is readable in %s",
  async (scheme) => {
    showIn(scheme);
    await reduceMotion();
    await showOpenFiles();
    const unreadable = () =>
      textsInSight().filter(({ contrast }) => contrast < 4.5);
    expect(textsInSight().map(({ text }) => text)).toContain("svc-live");
    for (const under of [
      row("api.py"),
      row("db.py"),
      button("shared"),
      button("Libraries of shared"),
      tab("api.py"),
      tab("cli.py"),
      sidebar,
      button("svc-live is missing: locate it or remove it from the workspace"),
      button("Workspace: Services"),
      page.getByText("def"),
    ]) {
      await under.hover();
      expect(unreadable()).toEqual([]);
    }
    await button("Close api.py").click();
    await button("Close cli.py").click();
    await expect.element(page.getByText("No file is open")).toBeVisible();
    expect(unreadable()).toEqual([]);
  },
);

test.each(["light", "dark"])(
  "code is readable selected and as the match the search is at, in %s",
  async (scheme) => {
    showIn(scheme);
    await showFiles({
      "api.py": '@post\ndef read(size=12): # note\n    return "text"\n',
    });
    await row("api.py").click();
    const note = page.getByText("# note");
    await expect.element(note).toBeVisible();
    await note.click();
    const pageColor = await groundOf(note.element());
    const code = document.querySelectorAll(".cm-line, .cm-line span");
    const colors = new Set(
      Array.from(code, (each) => getComputedStyle(each).color),
    );
    expect(colors.size).toBe(6);
    const expectReadable = async (element: Element) => {
      const ground = await groundOf(element);
      expect(ground).not.toBe(pageColor);
      const layer = { backgroundColor: ground, opacity: "1" };
      const contrasts = [...colors].map((color) => contrastOn([layer], color));
      expect(contrasts.filter((contrast) => contrast < 4.5)).toEqual([]);
    };
    await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}");
    await expectReadable(note.element());
    await userEvent.keyboard("{ControlOrMeta>}f{/ControlOrMeta}note{Enter}");
    const match = () => document.querySelector(".cm-searchMatch-selected");
    await expect.poll(match).not.toBeNull();
    await expectReadable(match() as Element);
  },
);

test("what moves takes 120 ms, and nothing moves under reduced motion", async () => {
  await showOpenFiles();
  const times = () =>
    [...document.querySelectorAll("body *")].map(
      (each) => getComputedStyle(each).transitionDuration,
    );
  expect(new Set(times())).toEqual(new Set(["0s", "0.12s"]));
  await reduceMotion();
  expect(new Set(times())).toEqual(new Set(["0s"]));
});

test("a decorator's name has one color, and what it is given its own", async () => {
  await showFiles({
    "api.py": '@app.post("/reports", tags=names)\ndef post(): pass',
  });
  await row("api.py").click();
  const at = page.getByText("@", { exact: true });
  await expect.element(at).toBeVisible();
  const { color } = getComputedStyle(at.element());
  const line = document.querySelector(".cm-line") as HTMLElement;
  const alike = [...line.querySelectorAll("span")]
    .filter((span) => getComputedStyle(span).color === color)
    .map(({ textContent }) => textContent);
  expect(alike.join("")).toBe("@app.post");
});
