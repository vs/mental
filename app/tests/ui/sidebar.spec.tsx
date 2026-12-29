/// <reference types="vite/client" />
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { HostError, Repository, Workspace } from "../../host/contract.ts";
import { App } from "../../ui/app.tsx";
import { reduceMotion, showIn, textsInSight } from "../support/contrast.ts";
import {
  breakOff,
  expectListRefused,
  expectReadAgain,
  expectReportedBeside,
  expectUsable,
  listUnreadTwice,
  unreadable,
} from "../support/failing-host.ts";
import {
  type LiveAnswers,
  missingSvcLive,
  recorded,
  recordedHost,
  services,
  shared,
  tools,
} from "../support/recorded-host.ts";
import { show } from "../support/show.ts";
import { panel, row, showFiles, shownTab } from "../support/shown-files.tsx";
import { switchable, workspaceList } from "../support/workspace-list.ts";
import "../../ui/theme.css";

const refused: HostError = {
  category: "validation",
  message: "That workspace is gone. Choose another one.",
};

const button = (name: string) =>
  page.getByRole("button", { name, exact: true });
const repositories = page.getByRole("list", { name: "Repositories" });
const alert = page.getByRole("alert");
const menu = page.getByRole("menu", { name: "Workspaces" });
const item = (name: string) =>
  page.getByRole("menuitemradio", { name: new RegExp(`^${name}\\b`) });
const manage = page.getByRole("menuitem", { name: "Manage workspaces…" });
const mark = button(
  "svc-live is missing: locate it or remove it from the workspace",
);

function showApp(found: Workspace[], changed: Partial<LiveAnswers> = {}) {
  const host = recordedHost({
    ...recorded,
    "workspace.list": () => workspaceList(found),
    ...changed,
  });
  show(<App host={host} />);
  return host;
}

test("F14 shows the workspace in a plain browser", async () => {
  showApp([services]);
  await expect.element(repositories).toBeVisible();
  const [first, second] = repositories.getByRole("listitem").elements();
  expect(first?.textContent).toContain("shared");
  expect(second?.textContent).toContain("svc-live");
  await expect.element(button("Workspace: Services")).toBeVisible();
  await expect.element(mark).toBeVisible();
  await expect
    .element(
      button("shared is missing: locate it or remove it from the workspace"),
    )
    .not.toBeInTheDocument();
});

test("the main window can't create a workspace, or add, locate or remove a folder", async () => {
  showApp([services]);
  await expect.element(mark).toBeVisible();
  const names = page
    .getByRole("button")
    .elements()
    .map((each) => each.getAttribute("aria-label") ?? each.textContent);
  expect(names).toEqual([
    "Sidebar",
    "Search files",
    "Search symbols",
    "Build model: shared",
    "Problems",
    "Show all commands",
    "shared",
    "Build the model of shared",
    "svc-live is missing: locate it or remove it from the workspace",
    "Workspace: Services",
  ]);
});

test("the mark on a missing folder opens Manage Workspaces there", async () => {
  const { asked } = showApp([services]);
  await mark.click();
  await expect.element(mark).toHaveFocus();
  expect(asked).toEqual([
    ["workspace.manage", { repository: missingSvcLive.id }],
  ]);
});

test("another workspace is chosen in the switcher", async () => {
  const one = { ...tools, id: shared.id, name: "One", repositories: [shared] };
  const { asked } = showApp([], switchable([services, tools, one]));
  await button("Workspace: Services").click();
  await expect
    .element(item("Services"))
    .toHaveAttribute("aria-checked", "true");
  await expect.element(item("Services")).toMatchTextContent("2 folders");
  await expect.element(item("Tools")).toHaveAttribute("aria-checked", "false");
  await expect.element(item("Tools")).toMatchTextContent("0 folders");
  await expect.element(item("One")).toMatchTextContent(/1 folder$/);
  await item("Tools").click();
  await expect.element(menu).not.toBeInTheDocument();
  await expect.element(button("Workspace: Tools")).toHaveFocus();
  await expect.element(repositories).not.toMatchTextContent("shared");
  expect(asked).toEqual([["workspace.switch", { workspace: tools.id }]]);
});

test("the workspace that is open isn't opened again", async () => {
  const { asked } = showApp([services, tools]);
  await button("Workspace: Services").click();
  await item("Services").click();
  await expect.element(menu).not.toBeInTheDocument();
  expect(asked).toEqual([]);
});

test("a workspace chosen during another request waits until it can be opened", async () => {
  const opened = Promise.withResolvers<void>();
  const { asked } = showApp([services, tools], {
    "workspace.manage": async () => {
      await opened.promise;
      return { ok: true, value: undefined };
    },
  });
  await mark.click();
  await button("Workspace: Services").click();
  for (const each of [item("Tools"), manage]) {
    await expect.element(each).toBeDisabled();
    each.element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(each).toHaveFocus();
  }
  opened.resolve();
  await expect.element(item("Tools")).toBeEnabled();
  await item("Tools").click();
  await expect.element(menu).not.toBeInTheDocument();
  expect(asked).toEqual([
    ["workspace.manage", { repository: missingSvcLive.id }],
    ["workspace.switch", { workspace: tools.id }],
  ]);
});

test("the switcher opens Manage Workspaces", async () => {
  const { asked } = showApp([services]);
  await button("Workspace: Services").click();
  await manage.click();
  await expect.element(menu).not.toBeInTheDocument();
  expect(asked).toEqual([["workspace.manage", {}]]);
});

test("the switcher is used from the keyboard", async () => {
  const { asked } = showApp([], {
    "workspace.list": () => workspaceList([services, tools], [], tools.id),
  });
  const switcher = button("Workspace: Tools");
  await expect.element(switcher).toBeVisible();
  switcher.element().focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(item("Tools")).toHaveFocus();
  for (const [key, next] of [
    ["ArrowDown", manage],
    ["ArrowDown", item("Services")],
    ["ArrowUp", manage],
    ["ArrowUp", item("Tools")],
    ["Home", item("Services")],
    ["End", manage],
    ["x", manage],
  ] as const) {
    await userEvent.keyboard(`{${key}}`);
    await expect.element(next).toHaveFocus();
  }
  await userEvent.keyboard("{Escape}");
  await expect.element(menu).not.toBeInTheDocument();
  await expect.element(switcher).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(item("Tools")).toHaveFocus();
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
  await expect.element(menu).not.toBeInTheDocument();
  await expect.element(button("Show all commands")).toHaveFocus();
  expect(asked).toEqual([]);
});

test("a menu left open doesn't come back with the sidebar", async () => {
  showApp([services]);
  const toggle = "{ControlOrMeta>}b{/ControlOrMeta}";
  await button("Workspace: Services").click();
  await expect.element(item("Services")).toHaveFocus();
  await userEvent.keyboard(toggle);
  await expect.element(repositories).not.toBeInTheDocument();
  await expect.element(button("Sidebar")).toHaveFocus();
  await userEvent.keyboard(toggle);
  await expect.element(repositories).toBeVisible();
  await expect.element(menu).not.toBeInTheDocument();
});

test("a hundred workspaces with long names stay in the window", async () => {
  await page.viewport(420, 500);
  const many = Array.from({ length: 100 }, (_, index) => ({
    ...tools,
    id: `6f0f2f0e-55a5-4c0e-9a55-${String(index).padStart(12, "0")}`,
    name: `${index} ${"reports-of-every-quarter".repeat(8)}`,
  }));
  const [, chosen] = many as [Workspace, Workspace];
  showApp([], {
    "workspace.list": () => workspaceList(many, [], chosen.id),
  });
  const switcher = button(`Workspace: ${chosen.name}`);
  await switcher.click();
  await expect.element(item(chosen.name)).toBeInViewport({ ratio: 1 });
  const { left, right, top, bottom, width } = menu
    .element()
    .getBoundingClientRect();
  expect(width).toBe(250);
  expect(left).toBeGreaterThanOrEqual(0);
  expect(right).toBeLessThanOrEqual(420);
  expect(top).toBeGreaterThanOrEqual(0);
  expect(bottom).toBeLessThan(switcher.element().getBoundingClientRect().top);
  expect(menu.element().scrollWidth).toBe(menu.element().clientWidth);
  await expect.element(manage).not.toBeInViewport();
  await userEvent.keyboard("{End}");
  await expect.element(manage).toBeInViewport({ ratio: 1 });
});

test("a change made in Manage Workspaces is shown without a restart", async () => {
  const found = [services, tools];
  const { tell } = showApp(found);
  await expect.element(button("Workspace: Services")).toBeVisible();
  found[0] = { ...services, name: "Reports" };
  tell("workspace.changed", { dropped: [], located: [] });
  await expect.element(button("Workspace: Reports")).toBeVisible();
});

test("a refused request says why until the next one works", async () => {
  const replies: ReturnType<LiveAnswers["workspace.switch"]>[] = [
    { ok: false, error: refused },
    { ok: true, value: undefined },
  ];
  showApp([services, tools], {
    "workspace.switch": () => replies.shift() ?? { ok: false, error: refused },
  });
  const choose = async () => {
    await button("Workspace: Services").click();
    await item("Tools").click();
  };
  await choose();
  await expect.element(alert).toMatchTextContent(refused.message);
  await choose();
  await expect.element(page.getByText(refused.message)).not.toBeInTheDocument();
});

test("a request that breaks off leaves the window usable", async () => {
  const { asked } = showApp([services], { "workspace.manage": breakOff });
  await expectUsable(mark, asked);
});

test("a workspace that can't be read is reported beside the others", async () => {
  showApp([], {
    "workspace.list": () => workspaceList([services], unreadable),
  });
  await expectReportedBeside(repositories);
});

test("a list that can't be read says why until it is read again", async () => {
  showApp([], listUnreadTwice());
  await expectListRefused();
  await expect
    .element(page.getByText("No workspace is open"))
    .not.toBeInTheDocument();
  await expectReadAgain(repositories);
});

test.each(["light", "dark"])("text is readable in %s", async (scheme) => {
  showIn(scheme);
  await reduceMotion();
  showApp([services, tools], {
    "workspace.switch": () => ({ ok: false, error: refused }),
  });
  await button("Workspace: Services").click();
  await item("Tools").click();
  await expect.element(page.getByText(refused.message)).toBeVisible();
  await button("Workspace: Services").click();
  await expect.element(manage).toBeVisible();
  for (const under of [item("Services"), item("Tools"), manage]) {
    await under.hover();
    const texts = textsInSight();
    expect(texts.map(({ text }) => text)).toEqual(
      expect.arrayContaining([
        ...services.repositories.map(({ name }) => name),
        refused.message,
        "Services",
        "2 folders",
        "Manage workspaces…",
      ]),
    );
    expect(texts.filter(({ contrast }) => contrast < 4.5)).toEqual([]);
  }
});

test("repositories of the same name are called by the ends that differ", async () => {
  const long = "deep".repeat(20);
  const twin = { ...missingSvcLive, name: shared.name };
  const path = `/home/${long}/shared`;
  const second = { ...twin, path, state: "present" as const };
  const third = { ...twin, id: "gone", path: "/gone/shared" };
  let repositories = [shared, second, third];
  const host = showApp([], {
    "workspace.list": () => workspaceList([{ ...services, repositories }]),
    "files.list": () => ({ ok: true, value: ["src/a.py"] }),
    "links.list": () => ({
      ok: true,
      value: { found: [{ from: second.id, to: shared.id }], problems: [] },
    }),
  });
  const called = button(`${long}/shared`);
  await expect.element(button("code/shared")).toBeVisible();
  await expect.element(page.getByTitle("/code/shared")).toBeVisible();
  await expect
    .element(
      button(
        "gone/shared is missing: locate it or remove it from the workspace",
      ),
    )
    .toBeVisible();
  await called.click();
  const links = page.getByRole("list", { name: `Links of ${long}/shared` });
  await expect
    .element(
      links.getByRole("button", { name: "code/shared, linked repository" }),
    )
    .toHaveAttribute("title", "/code/shared");

  // The start is what tells a long name apart.
  const shown = called.element().querySelector(".repository-name") as Element;
  expect(shown.scrollWidth).toBeGreaterThan(shown.clientWidth);
  expect(getComputedStyle(shown).direction).toBe("ltr");

  const becomes = (next: Repository[]) => {
    repositories = next;
    host.tell("workspace.changed", { dropped: [], located: [] });
  };
  becomes([shared, { ...third, path: "/far/code/shared" }]);
  await expect.element(button("/code/shared")).toBeVisible();
  await expect
    .element(
      button(
        "far/code/shared is missing: locate it or remove it from the workspace",
      ),
    )
    .toBeVisible();
  becomes([shared]);
  await expect.element(button("shared")).toBeVisible();
});

test("a name that isn't UTF-8 is shown with escapes, and taken for no other", async () => {
  const names = ["bad-\udce9.py", "bad-\\xE9.py", "d\udce9/a.py", "e/a.py"];
  const host = await showFiles(
    Object.fromEntries(names.map((name, index) => [name, `text ${index}`])),
  );
  const rows = page.getByRole("treeitem");
  const shown = ["d\\xE9", "e", "bad-\\\\xE9.py", "bad-\\xE9.py"];
  await expect
    .poll(() => rows.elements().map((each) => each.textContent))
    .toEqual(shown);
  expect(rows.elements().map((each) => each.getAttribute("title"))).toEqual(
    shown,
  );

  await row("bad-\\xE9.py").click();
  await expect.element(shownTab).toHaveAccessibleName("bad-\\xE9.py");
  await expect
    .element(shownTab)
    .toHaveAttribute("title", `${shared.path}/bad-\\xE9.py`);
  await expect
    .element(page.getByRole("textbox", { name: "Source of bad-\\xE9.py" }))
    .toHaveTextContent("text 0");
  await expect.element(panel).toMatchTextContent(/^shared \/ bad-\\xE9\.py/);
  expect(host.asked).toContainEqual([
    "files.read",
    { repository: shared.id, path: "bad-\udce9.py" },
  ]);

  await row("d\\xE9").click();
  await row("e").click();
  await row("a.py").first().dblClick();
  await row("a.py").last().dblClick();
  await expect
    .element(page.getByRole("tab", { name: /a\.py.*d\\xE9/ }))
    .toBeVisible();

  await userEvent.keyboard("{Home}d");
  await expect
    .element(page.getByRole("tree"))
    .toHaveAttribute("aria-activedescendant", rows.first().element().id);
});
