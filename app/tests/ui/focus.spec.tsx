import { expect, onTestFinished, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { Build, ServerStatus } from "../../host/contract.ts";
import { ManageWorkspaces } from "../../ui/manage.tsx";
import {
  missingSvcLive,
  recorded,
  recordedHost,
  services,
  shared,
} from "../support/recorded-host.ts";
import { show } from "../support/show.ts";
import { button, row, showFiles, tab } from "../support/shown-files.tsx";

const FOCUSABLE = "a[href], button, input, [tabindex], [contenteditable=true]";

/** What Tab can reach: all of the page, or of the question that is open. */
function reachable(): Element[] {
  const from = document.querySelector("dialog:modal") ?? document.body;
  return [...from.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (each) => each.tabIndex >= 0 && each.checkVisibility(),
  );
}

const hasOutline = (element: Element) => {
  const { outlineStyle, outlineWidth } = getComputedStyle(element);
  return outlineStyle !== "none" && Number.parseFloat(outlineWidth) > 0;
};

/** The caret is enough in the editor, and where a dialog is all about one field. */
const SHOWN_BY_CARET = "[role=combobox], [contenteditable=true]";

/** By an outline of its own or of its active row, or by the caret in a text. */
function isFocusVisible(element: Element): boolean {
  const active = element.getAttribute("aria-activedescendant");
  const activeRow = active && document.getElementById(active);
  return (
    hasOutline(element) ||
    (activeRow ? hasOutline(activeRow) : false) ||
    element.matches(SHOWN_BY_CARET)
  );
}

/** Each stop of Tab, until it comes back to one of them. */
async function walk(): Promise<Element[]> {
  const stops: Element[] = [];
  for (;;) {
    await userEvent.tab();
    const stop = document.activeElement as Element;
    if (stops.includes(stop)) return stops;
    if (stop === document.body) continue;
    expect.soft(isFocusVisible(stop), stop.outerHTML.slice(0, 200)).toBe(true);
    stops.push(stop);
  }
}

const failed: ServerStatus = {
  repository: shared.id,
  language: "python",
  state: "failed",
  problem: {
    message: "ty ended.",
    command: null,
    said: null,
    asksProgram: true,
  },
};

const built: Build = {
  path: shared.path,
  startedAt: 0,
  end: {
    kind: "finished",
    code: 0,
    problems: [
      {
        code: "move-race",
        message: "Two actions race.",
        place: { path: "b.py", line: 0, column: 0 },
      },
    ],
    hasModel: true,
    whyUnplaced: null,
  },
};

const press = (keys: string) => userEvent.keyboard(keys);

async function openAll() {
  const host = await showFiles({ "src/a.py": "one = 1\n", "b.py": "two\n" });
  await row("src").click();
  await row("a.py").dblClick();
  await row("b.py").click();
  await expect.element(page.getByRole("textbox")).toBeVisible();
  await button("Find usages").click();
  host.tell("servers.changed", [failed]);
  await expect.element(button("Restart")).toBeVisible();
}

async function openSource() {
  const host = await showFiles({ "b.py": "two\n" });
  await row("b.py").click();
  await expect.element(page.getByRole("textbox")).toBeVisible();
  return host;
}

async function openBuild(build: Build) {
  const host = await openSource();
  host.tell("build.changed", build);
  await press("{ControlOrMeta>}j{/ControlOrMeta}");
  await expect
    .element(page.getByRole("complementary", { name: "Model of shared" }))
    .toBeVisible();
}

function openManage() {
  show(<ManageWorkspaces host={recordedHost(recorded)} />);
  return expect
    .element(page.getByRole("heading", { name: services.name }))
    .toBeVisible();
}

test.each<[string, () => Promise<unknown>]>([
  ["nothing open", () => showFiles({})],
  ["all of the main window open", openAll],
  [
    "a file closed again",
    async () => {
      await openAll();
      tab("b.py").element().focus();
      await press("{Delete}");
      await expect.element(tab("b.py")).not.toBeInTheDocument();
    },
  ],
  [
    "the find panel open",
    async () => {
      await openSource();
      await press("{ControlOrMeta>}f{/ControlOrMeta}");
      await expect
        .element(page.getByRole("textbox", { name: "Find" }))
        .toHaveFocus();
    },
  ],
  ["the problems of a model open", () => openBuild(built)],
  ["a build under way", () => openBuild({ ...built, end: null })],
  [
    "a missing folder marked",
    async () => {
      await showFiles({});
      await expect
        .element(
          button(
            "svc-live is missing: locate it or remove it from the workspace",
          ),
        )
        .toBeVisible();
    },
  ],
  [
    "the palette open",
    async () => {
      await showFiles({});
      await button("Show all commands").click();
    },
  ],
  [
    "the file search open",
    async () => {
      await showFiles({});
      await press("{ControlOrMeta>}p{/ControlOrMeta}");
      await expect.element(page.getByRole("combobox")).toHaveFocus();
    },
  ],
  ["Manage Workspaces", openManage],
  [
    "Manage Workspaces open at a missing folder",
    async () => {
      window.location.hash = missingSvcLive.id;
      onTestFinished(() => {
        window.location.hash = "";
      });
      await openManage();
      await expect.element(button("Locate svc-live")).toBeVisible();
    },
  ],
  [
    "a workspace renamed",
    async () => {
      await openManage();
      await button("Rename").click();
    },
  ],
  [
    "a question open",
    async () => {
      await openManage();
      await button("Remove workspace").click();
    },
  ],
])("Tab shows where it is and gets everywhere, with %s", async (_, open) => {
  await open();
  (document.activeElement as HTMLElement).blur();
  const stops = await walk();
  const missed = reachable().filter((each) => !stops.includes(each));
  expect(missed.map(({ outerHTML }) => outerHTML.slice(0, 200))).toEqual([]);
  expect(stops).not.toEqual([]);
});

test("the arrows show where they are in the open switcher", async () => {
  await showFiles({});
  const switcher = button(`Workspace: ${services.name}`);
  switcher.element().focus();
  await press("{Enter}");
  const items = page.getByRole("menu").element().querySelectorAll("button");
  expect(items.length).toBeGreaterThan(1);
  for (const item of items) {
    await expect.element(item).toHaveFocus();
    expect.soft(hasOutline(item), item.outerHTML.slice(0, 200)).toBe(true);
    await press("{ArrowDown}");
  }
  expect(document.activeElement).toBe(items[0]);
});
