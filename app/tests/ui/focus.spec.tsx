import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { ServerStatus } from "../../host/contract.ts";
import { ManageWorkspaces } from "../../ui/manage.tsx";
import {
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

/** By an outline of its own or of its active row, or by the caret in a text. */
function isFocusVisible(element: Element): boolean {
  const active = element.getAttribute("aria-activedescendant");
  const activeRow = active && document.getElementById(active);
  return (
    hasOutline(element) ||
    (activeRow ? hasOutline(activeRow) : false) ||
    element.matches("input, [contenteditable=true]")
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
      await userEvent.keyboard("{Delete}");
      await expect.element(tab("b.py")).not.toBeInTheDocument();
    },
  ],
  [
    "a picker open",
    async () => {
      await showFiles({});
      await button("Show all commands").click();
    },
  ],
  ["Manage Workspaces", openManage],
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
