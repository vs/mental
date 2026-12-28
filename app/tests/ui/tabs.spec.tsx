import { EditorView } from "@codemirror/view";
import { expect, onTestFinished, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import {
  missingSvcLive,
  services,
  shared,
  tools,
} from "../support/recorded-host.ts";
import {
  button,
  panel,
  row,
  showFiles,
  shownTab,
  tab,
  tellChanged,
} from "../support/shown-files.tsx";
import { switchable, workspaceList } from "../support/workspace-list.ts";

const disk = { "a.py": "# a", "b.py": "# b", "c.py": "# c" };
const tabs = page.getByRole("tab");
const names = () => tabs.elements().map(({ textContent }) => textContent);

async function openLasting(...paths: string[]) {
  for (const path of paths) await row(path).dblClick();
}

test("F4 opens tabs", async () => {
  await showFiles({ "client.py": "# client", "report.py": "# report" });
  await row("client.py").click();
  await row("report.py").click();
  await expect.element(tabs).toHaveAccessibleName("report.py");
  await expect.element(panel).toMatchTextContent("# report");

  await row("client.py").dblClick();
  await row("report.py").click();
  await expect.poll(names).toEqual(["client.py", "report.py"]);
  await expect.element(shownTab).toHaveAccessibleName("report.py");
});

test("a click on a tab shows it, and a double click makes it lasting", async () => {
  await showFiles(disk);
  await openLasting("a.py");
  await row("b.py").click();
  await tab("a.py").click();
  await expect.element(panel).toMatchTextContent("# a");
  await tab("b.py").dblClick();
  await row("c.py").click();
  await expect.poll(names).toEqual(["a.py", "b.py", "c.py"]);
});

test("the tabs are used from the keyboard", async () => {
  await showFiles(disk);
  await openLasting("a.py", "b.py");
  await row("c.py").click();
  await tab("c.py").click();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(tab("a.py")).toHaveFocus();
  await expect.element(panel).toMatchTextContent("# a");
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(tab("c.py")).toHaveFocus();
  await userEvent.keyboard("{Home}{ArrowRight}");
  await expect.element(tab("b.py")).toHaveFocus();
  await userEvent.keyboard("{End}{Enter}");
  await expect.element(tab("c.py")).not.toHaveClass("temporary");
  await expect.element(tab("a.py")).toHaveAttribute("tabindex", "-1");
  await userEvent.keyboard("{Delete}");
  await expect.element(tab("b.py")).toHaveFocus();
  await userEvent.keyboard("x");
  expect(names()).toEqual(["a.py", "b.py"]);
});

test("closing a tab moves the focus to the one shown, or the sidebar", async () => {
  await showFiles(disk);
  await openLasting("a.py", "b.py");
  await button("Close a.py").click();
  await expect.element(tab("b.py")).toHaveFocus();
  await button("Close b.py").click();
  await expect
    .element(page.getByRole("list", { name: "Repositories" }))
    .toHaveFocus();
  await expect.element(page.getByText("No file is open")).toBeVisible();
});

const CLOSE = "{ControlOrMeta>}w{/ControlOrMeta}";
const source = (name: string) =>
  page.getByRole("textbox", { name: `Source of ${name}` });

test("the key closes the tab shown, and the next source takes the focus", async () => {
  await showFiles(disk);
  await openLasting("a.py", "b.py", "c.py");
  await source("c.py").click();
  await userEvent.keyboard(CLOSE);
  await expect.element(source("b.py")).toHaveFocus();
  expect(names()).toEqual(["a.py", "b.py"]);
  await userEvent.keyboard("{ControlOrMeta>}f{/ControlOrMeta}");
  await expect
    .element(page.getByRole("textbox", { name: "Find" }))
    .toHaveFocus();
  await userEvent.keyboard(CLOSE);
  await expect.element(source("a.py")).toHaveFocus();
  await userEvent.keyboard(CLOSE);
  await expect
    .element(page.getByRole("list", { name: "Repositories" }))
    .toHaveFocus();
  await expect.element(page.getByText("No file is open")).toBeVisible();
  await userEvent.keyboard(CLOSE);
  await expect.element(row("a.py")).toBeVisible();
});

test("the key closes the tab shown without a focus, and gives it to nothing", async () => {
  await showFiles(disk);
  await openLasting("a.py", "b.py");
  await source("b.py").click();
  (document.activeElement as HTMLElement).blur();
  for (const left of [["a.py"], []]) {
    await userEvent.keyboard(CLOSE);
    await expect.poll(names).toEqual(left);
    expect(document.activeElement).toBe(document.body);
  }
});

test("beside a file that can't be read, the focus stays in the page", async () => {
  await showFiles(disk, {
    "files.read": ({ path }) =>
      path === "c.py"
        ? { ok: true, value: { kind: "text", text: "# c", highlight: true } }
        : {
            ok: false,
            error: { category: "unavailable", message: "Not now." },
          },
  });
  await openLasting("a.py", "b.py", "c.py");
  await source("c.py").click();
  await userEvent.keyboard(CLOSE);
  await expect.element(page.getByText("Not now.")).toBeVisible();
  await expect.element(panel).toHaveFocus();
  await tab("b.py").click();
  await userEvent.keyboard(CLOSE);
  await expect.element(shownTab).toHaveAccessibleName("a.py");
  await expect.element(page.getByRole("main")).toHaveFocus();
});

test.each([
  ["with the focus gives it to the page", () => {}, true],
  [
    "with the focus, in a window without it, gives it to the page",
    // What the browser sends when the window itself loses the focus.
    (focused: HTMLElement) =>
      focused.dispatchEvent(new FocusEvent("focusout", { bubbles: true })),
    true,
  ],
  [
    "after the focus was taken from it gives it to nothing",
    (focused: HTMLElement) => focused.blur(),
    false,
  ],
])("a message that ends by itself %s", async (_, leave, hasFocus) => {
  let isReadable = false;
  const host = await showFiles(disk, {
    "files.read": () =>
      isReadable
        ? { ok: true, value: { kind: "text", text: "# a", highlight: true } }
        : {
            ok: false,
            error: { category: "unavailable", message: "Not now." },
          },
  });
  await openLasting("a.py");
  const again = button("Try again").element() as HTMLElement;
  again.focus();
  leave(again);
  isReadable = true;
  tellChanged(host, "a.py");
  await expect.element(source("a.py")).toBeVisible();
  await expect.element(page.getByText("Not now.")).not.toBeInTheDocument();
  // The focus is given only after the text is drawn.
  await new Promise((later) => setTimeout(later, 300));
  expect(document.activeElement).toBe(
    hasFocus ? panel.element() : document.body,
  );
});

test("a held key closes one tab, and the focus stays in the sidebar", async () => {
  await showFiles(disk);
  await openLasting("a.py", "b.py", "c.py");
  await expect.element(page.getByRole("tree")).toHaveFocus();
  await userEvent.keyboard("{ControlOrMeta>}{w>3/}{/ControlOrMeta}");
  await expect.poll(names).toEqual(["a.py", "b.py"]);
  await expect.element(page.getByRole("tree")).toHaveFocus();
});

test("while a picker is open, the key closes no tab, but its command does", async () => {
  await showFiles(disk);
  await openLasting("a.py", "b.py");
  await source("b.py").click();
  await userEvent.keyboard("{ControlOrMeta>}{Shift>}p{/Shift}{/ControlOrMeta}");
  await expect.element(page.getByRole("combobox")).toHaveFocus();
  await userEvent.keyboard(`${CLOSE}close tab`);
  const found = page.getByRole("option", { name: /^Close tab/ });
  await expect.element(found).toHaveAttribute("aria-selected", "true");
  expect(names()).toEqual(["a.py", "b.py"]);
  await userEvent.keyboard("{Enter}");
  await expect.element(source("a.py")).toHaveFocus();
  expect(names()).toEqual(["a.py"]);
});

test("tabs of the same name say where their files are", async () => {
  await showFiles({ "a/b/c.py": "", "d/c.py": "", "c.py": "", "e.py": "" });
  await row("a/b").click();
  await row("d").click();
  for (const each of row("c.py").elements()) await userEvent.dblClick(each);
  await openLasting("e.py");
  await expect
    .poll(names)
    .toEqual(["c.py shared/a/b", "c.py shared/d", "c.py shared", "e.py"]);
});

/** Opens `src/a.py` of two repositories of the same name at these paths. */
async function openOfBoth(one: string, two: string) {
  const repositories = [
    { ...shared, path: one },
    { ...shared, path: two, id: missingSvcLive.id },
  ];
  await showFiles(
    { "src/a.py": "" },
    {
      "workspace.list": () => workspaceList([{ ...services, repositories }]),
    },
  );
  await page
    .getByTitle(two, { exact: true })
    .getByRole("button")
    .first()
    .click();
  await expect.poll(() => row("src").elements()).toHaveLength(2);
  await row("src").first().click();
  await row("src").last().click();
  for (const each of row("a.py").elements()) await userEvent.dblClick(each);
}

test("tabs of repositories with the same name say where those are", async () => {
  await openOfBoth("/code/one/shared", "/code/two/shared");
  const [first, second] = ["one/shared/src", "two/shared/src"];
  await expect.poll(names).toEqual([`a.py ${first}`, `a.py ${second}`]);
  const title = `/code/${second}/a.py`;
  await expect.element(tabs.last()).toHaveAttribute("title", title);
  await button(`Close a.py ${first}`).click();
  await expect.element(tabs).toHaveAttribute("title", title);
  await expect.poll(names).toEqual(["a.py"]);
});

test("tabs say where their files are if a repository is called like another's folder", async () => {
  const repositories = [
    { ...shared, path: "/z/shared" },
    { ...shared, name: "api", path: "/k/shared/api", id: "shared-api" },
    { ...shared, name: "api", path: "/home/api", id: "home-api" },
  ];
  await showFiles(
    { "api/x.py": "", "x.py": "" },
    {
      "workspace.list": () => workspaceList([{ ...services, repositories }]),
      "files.list": ({ repository }) => ({
        ok: true,
        value: [repository === shared.id ? "api/x.py" : "x.py"],
      }),
    },
  );
  await row("api").click();
  await openLasting("x.py");
  await row("api").click();
  await button("shared/api").click();
  await openLasting("x.py");
  await expect.poll(names).toEqual(["x.py /z/shared/api", "x.py shared/api"]);
  await expect.element(tab("x.py /z/shared/api")).toBeVisible();
  await expect.element(tab("x.py shared/api")).toBeVisible();
});

const deepEnd = (folder: string) => `${folder}/${"end/".repeat(20)}shared`;
const deep = (folder: string) => `/${"start/".repeat(20)}${deepEnd(folder)}`;

test("a tab with a long path shows where it differs, and tells it whole", async () => {
  await openOfBoth(deep("one"), deep("W".repeat(255)));
  await expect.poll(names).toEqual(["a.py one/…", `a.py ${"W".repeat(24)}…`]);
  for (const detail of document.querySelectorAll(".tab-detail")) {
    expect(detail.scrollWidth).toBe(detail.clientWidth);
  }
  const whole = `${deepEnd("one")}/src`;
  await expect.element(tabs.first()).toHaveAccessibleName(`a.py ${whole}`);
  await expect
    .element(tabs.first())
    .toHaveAttribute("title", `${deep("one")}/src/a.py`);
  await expect.element(button(`Close a.py ${whole}`)).toBeInTheDocument();
});

test("a tab stays narrow when only two long parts tell it apart", async () => {
  const [wide, wider] = ["M".repeat(24), "W".repeat(24)];
  await openOfBoth(deep(`${wide}${wider}`), deep(`${wide}x${wider}`));
  await expect
    .poll(names)
    .toEqual([`a.py ${wide}${wider}/…`, `a.py …x${"W".repeat(23)}…`]);
  const { width } = tabs.first().element().getBoundingClientRect();
  expect(width).toBeLessThan(460);
});

test("the tab shown is in sight, with the button that closes it", async () => {
  await page.viewport(600, 800);
  onTestFinished(() => page.viewport(1280, 800));
  const disk = Object.fromEntries(
    Array.from({ length: 15 }, (_, index) => [`module_${index + 10}.py`, ""]),
  );
  await showFiles(disk);
  await openLasting(...Object.keys(disk));
  const strip = page.getByRole("tablist").element();
  const inSight = (name: string) => {
    const { left, right } = button(name).element().getBoundingClientRect();
    const bounds = strip.getBoundingClientRect();
    return left >= bounds.left && right <= bounds.right;
  };
  await expect.poll(() => inSight("Close module_24.py")).toBe(true);
  expect(inSight("Close module_10.py")).toBe(false);
  await row("module_10.py").click();
  await expect.poll(() => inSight("Close module_10.py")).toBe(true);
});

const present = { ...missingSvcLive, state: "present" as const };
const both = { ...services, repositories: [shared, present] };

test("a path in two repositories opens twice, until one is removed", async () => {
  const found = [both];
  const host = await showFiles(disk, {
    "workspace.list": () => workspaceList(found),
    "files.read": ({ repository }) => ({
      ok: true,
      value: { kind: "text", text: `in ${repository}`, highlight: true },
    }),
  });
  await row("a.py").dblClick();
  await button("svc-live").click();
  await expect.poll(() => row("a.py").elements()).toHaveLength(2);
  await row("a.py").last().dblClick();
  await expect.poll(names).toEqual(["a.py shared", "a.py svc-live"]);
  await expect.element(panel).toMatchTextContent(`in ${present.id}`);
  await tabs.first().click();
  await expect.element(panel).toMatchTextContent(`in ${shared.id}`);
  found[0] = { ...both, repositories: [present] };
  host.tell("workspace.changed", { dropped: [shared.id], located: [] });
  await expect.poll(names).toEqual(["a.py"]);
  await expect.element(panel).toMatchTextContent(`in ${present.id}`);
});

test("each workspace keeps its own tabs", async () => {
  await showFiles(disk, switchable([services, tools]));
  const choose = async (from: string, to: string) => {
    await button(`Workspace: ${from}`).click();
    await page
      .getByRole("menuitemradio", { name: new RegExp(`^${to}`) })
      .click();
  };
  await openLasting("a.py");
  await choose("Services", "Tools");
  await expect.element(tabs).not.toBeInTheDocument();
  await choose("Tools", "Services");
  await expect.element(panel).toMatchTextContent("# a");
  await expect.element(row("a.py")).toBeVisible();
});

test("an answer that comes after its tab was replaced or closed is left", async () => {
  const slow = Promise.withResolvers<void>();
  const answered: string[] = [];
  await showFiles(disk, {
    "files.read": async ({ path }) => {
      if (path === "a.py") await slow.promise;
      answered.push(path);
      return {
        ok: true,
        value: { kind: "text", text: `# ${path}`, highlight: true },
      };
    },
  });
  await row("a.py").click();
  await expect.element(panel).toHaveAttribute("aria-busy", "true");
  await row("b.py").click();
  await expect.element(panel).toMatchTextContent("# b.py");
  slow.resolve();
  await expect.poll(() => answered).toContain("a.py");
  await expect.element(panel).toMatchTextContent("# b.py");
  await expect.poll(names).toEqual(["b.py"]);
});

test("a read that breaks off says so, and can be tried again", async () => {
  let broken = true;
  await showFiles(disk, {
    "files.read": () => {
      if (broken) throw new Error("broken off");
      return {
        ok: true,
        value: { kind: "text", text: "# back", highlight: true },
      };
    },
  });
  await row("a.py").click();
  await expect.element(panel).toMatchTextContent("broken off");
  broken = false;
  await button("Try again").click();
  await expect.element(panel).toMatchTextContent("# back");
});

test.each(["before", "after"])(
  "a tab closed %s its file was read shows nothing old when it is back",
  async (closed) => {
    const reads: PromiseWithResolvers<string>[] = [];
    await showFiles(disk, {
      "files.read": async () => {
        const read = Promise.withResolvers<string>();
        reads.push(read);
        const text = await read.promise;
        return { ok: true, value: { kind: "text", text, highlight: true } };
      },
    });
    const close = () => button("Close a.py").click();
    await row("a.py").click();
    if (closed === "before") await close();
    reads[0]?.resolve("# old");
    if (closed === "after") {
      await expect.element(panel).toMatchTextContent("# old");
      await close();
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
    await row("a.py").click();
    await expect.poll(() => reads).toHaveLength(2);
    await expect.element(panel).toHaveAttribute("aria-busy", "true");
    reads[1]?.resolve("# new");
    await expect.element(panel).toMatchTextContent("# new");
  },
);

test("a file closed and opened again starts at its first line", async () => {
  const text = Array.from({ length: 400 }, (_, index) => `line ${index}`);
  await showFiles({ "long.py": text.join("\n") });
  const scroller = () => document.querySelector(".cm-scroller") as HTMLElement;
  await row("long.py").click();
  await expect.element(page.getByText("line 3", { exact: true })).toBeVisible();
  scroller().scrollTop = 4_000;
  await expect.element(page.getByText("line 210")).toBeVisible();
  await button("Close long.py").click();
  await row("long.py").click();
  await expect.element(page.getByText("line 3", { exact: true })).toBeVisible();
  expect(scroller().scrollTop).toBe(0);
});

test("a source and a tree that are closed leave nothing listening", async () => {
  await showFiles(disk);
  await row("a.py").click();
  await expect.element(panel).toMatchTextContent("# a");
  const editor = vi.spyOn(EditorView.prototype, "destroy");
  onTestFinished(() => editor.mockRestore());
  const sidebar = document.querySelector(".sidebar-trees") as HTMLElement;
  const stopped = vi.spyOn(sidebar, "removeEventListener");
  await button("Close a.py").click();
  await expect.element(panel).not.toBeInTheDocument();
  expect(editor).toHaveBeenCalledOnce();
  await button("shared").click();
  await expect.element(page.getByRole("tree")).not.toBeInTheDocument();
  expect(stopped.mock.calls.map(([event]) => event)).toEqual(["scroll"]);
});

test("files stay open when another folder is removed", async () => {
  const found = [services];
  const host = await showFiles(
    { "a.py": "one\n" },
    { "workspace.list": () => workspaceList(found) },
  );
  await row("a.py").click();
  await expect.element(tab("a.py")).toBeVisible();
  found[0] = { ...services, repositories: [shared] };
  host.tell("workspace.changed", {
    dropped: [missingSvcLive.id],
    located: [],
  });
  await expect.element(page.getByText("svc-live")).not.toBeInTheDocument();
  await expect.element(tab("a.py")).toBeVisible();
});
