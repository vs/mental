import { expect, onTestFinished, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { Params, Repository, Workspace } from "../../host/contract.ts";
import { App } from "../../ui/app.tsx";
import { ManageWorkspaces } from "../../ui/manage.tsx";
import {
  type LiveAnswers,
  missingSvcLive,
  type RecordedHost,
  recorded,
  recordedHost,
  services,
  shared,
  tools,
} from "../support/recorded-host.ts";
import { show } from "../support/show.ts";
import {
  button,
  panel,
  row,
  showApp,
  showFiles,
  shownTab,
} from "../support/shown-files.tsx";
import { switchable, workspaceList } from "../support/workspace-list.ts";
import "../../ui/theme.css";

const PALETTE = "{ControlOrMeta>}{Shift>}p{/Shift}{/ControlOrMeta}";
const FILES = "{ControlOrMeta>}p{/ControlOrMeta}";
const FIND = "{ControlOrMeta>}f{/ControlOrMeta}";
const BACK = "{Control>}-{/Control}";
const FORWARD = "{Control>}{Shift>}-{/Shift}{/Control}";
const USAGES = "{Shift>}{F12}{/Shift}";

const palette = page.getByRole("dialog", { name: "All commands" });
const query = page.getByRole("combobox", { name: "All commands" });
const option = (name: string) => page.getByRole("option", { name });
const listed = () =>
  page
    .getByRole("option")
    .elements()
    .map(({ textContent }) => textContent);
const source = (name: string) =>
  page.getByRole("textbox", { name: `Source of ${name}` });
const findField = page.getByRole("textbox", { name: "Find" });
const press = (keys: string) => userEvent.keyboard(keys);

/** Chooses a command by the keys alone, once the palette has it on top. */
async function choose(words: string, title: string) {
  await press(PALETTE);
  await expect.element(query).toHaveFocus();
  await press(words);
  await expect.element(option(title)).toHaveAttribute("aria-selected", "true");
  await press("{Enter}");
  await expect.element(palette).not.toBeInTheDocument();
}

const askedOf = (host: RecordedHost, name: string) =>
  host.asked.filter(([asked]) => asked === name).map(([, params]) => params);

/** Finds this file for each search. */
function finding(host: () => RecordedHost, path: string) {
  return ({ search }: Params<"names.search">) => {
    host().tell("names.found", {
      search,
      results: [
        {
          place: { repository: shared.id, path, line: 0, column: 0 },
          symbol: null,
        },
      ],
      more: 0,
      isCut: false,
      waiting: [],
      problems: [],
    });
    return { ok: true, value: undefined } as const;
  };
}

/** A workspace without folders and one whose code can be read and built. */
function twoWorkspaces(): RecordedHost {
  const found: Workspace[] = [
    { ...tools, repositories: [] },
    { ...services, repositories: [shared] },
  ];
  const lib: Repository = { ...missingSvcLive, name: "lib", state: "present" };
  const files = {
    "src/client.py": "from base import Base\n",
    "src/base.py": "class Base: ...\n",
  };
  const host: RecordedHost = recordedHost({
    ...recorded,
    ...switchable(found),
    "workspace.add": () => {
      found[0] = { ...tools, repositories: [lib] };
      return { ok: true, value: lib };
    },
    "files.list": () => ({ ok: true, value: Object.keys(files) }),
    "files.read": ({ path }) => ({
      ok: true,
      value: {
        kind: "text",
        text: files[path as keyof typeof files],
        highlight: true,
      },
    }),
    "names.search": finding(() => host, "src/client.py"),
    "navigation.declaration": () => ({
      ok: true,
      value: [
        {
          place: {
            repository: shared.id,
            path: "src/base.py",
            line: 0,
            column: 6,
          },
          installedCopy: null,
          problem: null,
        },
      ],
    }),
  });
  return host;
}

const WITH_SHORTCUTS = expect.arrayContaining([
  expect.stringMatching(/^Search files(⌘|Ctrl\+)P$/),
  "Go to declarationF12",
  expect.stringMatching(/^Find usages(⇧|Shift\+)F12$/),
  expect.stringMatching(/^Forward(⌃⌘→ or ⌃⇧|Ctrl\+Shift\+)-$/),
  "Build the model of shared",
  "Switch to workspace Tools",
  "Manage workspaces…",
]);

test("F9 works by keyboard", async () => {
  const host = twoWorkspaces();
  const showPage = show(<App host={host} />);
  await choose("manage", "Manage workspaces…");
  expect(askedOf(host, "workspace.manage")).toEqual([{}]);

  showPage(<ManageWorkspaces host={host} />);
  await expect
    .element(page.getByRole("heading", { name: "Tools" }))
    .toBeVisible();
  await choose("add folder", "Add a folder to Tools…");
  await expect.element(button("Remove lib from the workspace")).toBeVisible();

  showPage(<App host={host} />);
  await expect.element(button("Workspace: Tools")).toBeVisible();
  await choose("switch", "Switch to workspace Services");
  await expect.element(button("Workspace: Services")).toBeVisible();

  await press(FILES);
  await expect
    .element(page.getByRole("option", { name: /^client\.py/ }))
    .toBeVisible();
  await press("{Enter}");
  await expect.element(source("client.py")).toHaveFocus();

  await press("{End}{F12}");
  await expect.element(source("base.py")).toHaveFocus();

  await press("{End}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}");
  await press(USAGES);
  await expect
    .element(page.getByRole("complementary", { name: "Usages of Base" }))
    .toBeVisible();
  await press("{Escape}");

  await press(BACK);
  await expect.element(source("client.py")).toBeVisible();
  await press(PALETTE);
  await expect.element(query).toHaveFocus();
  expect(listed()).toEqual(WITH_SHORTCUTS);
  await press("{Escape}");
  await choose("build", "Build the model of shared");
  expect(askedOf(host, "build.start")).toEqual([{ repository: shared.id }]);
});

const TWO = { "a.py": "one = 1\n", "b.py": "two = 2\n" };

test("the strip has a button that shows all commands, and its key hides them", async () => {
  await showFiles(TWO);
  const all = button("Show all commands");
  await expect
    .element(all)
    .toHaveAttribute(
      "title",
      expect.stringMatching(/^Show all commands \((⇧⌘|Ctrl\+Shift\+)P\)$/),
    );
  await all.click();
  await expect.element(palette).toBeVisible();
  expect(listed()).not.toContainEqual(
    expect.stringContaining("Show all commands"),
  );
  await press(PALETTE);
  await expect.element(palette).not.toBeInTheDocument();
  await expect.element(all).toHaveFocus();
});

test("the palette finds a command by the words of its title, in any order", async () => {
  await showFiles(TWO);
  await press(PALETTE);
  await expect.element(page.getByRole("status").last()).toBeInTheDocument();
  await press("SHARED  model");
  await expect.poll(listed).toEqual(["Build the model of shared"]);
  await expect
    .element(palette.getByRole("status"))
    .toHaveTextContent("1 command.");
  await press("x");
  await expect.poll(listed).toEqual([]);
  await expect
    .element(palette.getByRole("status"))
    .toHaveTextContent("No command found.");
});

test("initials find a command after whole words", async () => {
  const jobs: Repository = { ...shared, name: "report-jobs 3 (old) & co" };
  const sfx: Repository = { ...shared, id: missingSvcLive.id, name: "sfx" };
  const repositories = [jobs, sfx];
  showApp({
    "workspace.list": () => workspaceList([{ ...services, repositories }]),
  });
  await expect.element(button("Workspace: Services")).toBeVisible();
  const ofJobs = "Build the model of report-jobs 3 (old) & co";
  const ofSfx = "Build the model of sfx";
  const search = expect.stringMatching(/^Search files/);
  await press(PALETTE);
  for (const [words, found] of [
    ["bm", [ofJobs, ofSfx]],
    ["BM", [ofJobs, ofSfx]],
    ["b  tm", [ofJobs, ofSfx]],
    ["btmorj3oc", [ofJobs]],
    ["rj3", [ofJobs]],
    ["mtb", []],
    ["bmm", []],
    ["bm&", []],
    ["sf", [ofSfx, search]],
    ["sear", [search, expect.stringMatching(/^Search symbols/)]],
  ] as const) {
    await query.fill(words);
    await expect.poll(listed).toEqual(found);
  }
});

test("the palette leaves out what can't be done now", async () => {
  await showFiles(TWO);
  await press(PALETTE);
  await expect.element(query).toHaveFocus();
  expect(listed().join()).not.toMatch(/Find in file|Back|declaration/);
  await press("{Escape}");
  await row("a.py").click();
  await expect.element(source("a.py")).toBeVisible();
  await press(PALETTE);
  await expect.element(query).toHaveFocus();
  expect(listed().join()).toMatch(/Find in file.*declaration/);
});

test("a command that the arrows reached leaves the palette with its reason", async () => {
  const host = await showFiles(TWO);
  const running = { path: shared.path, startedAt: 0, end: null };
  host.tell("build.changed", running);
  await press(PALETTE);
  const cancel = palette.getByRole("option", {
    name: "Cancel the build of shared",
  });
  await expect.element(cancel).toBeVisible();
  const index = listed().indexOf("Cancel the build of shared");
  await press("{ArrowDown}".repeat(index));
  await expect.element(cancel).toHaveAttribute("aria-selected", "true");
  host.tell("build.changed", { ...running, end: { kind: "canceled" } });
  await expect.element(cancel).not.toBeInTheDocument();
  await expect
    .element(palette.getByRole("option").first())
    .toHaveAttribute("aria-selected", "true");
});

test("one picker gives way to another", async () => {
  await showFiles(TWO);
  await press(FILES);
  const files = page.getByRole("dialog", { name: "Search files" });
  await expect.element(files).toBeVisible();
  await press(PALETTE);
  await expect.element(palette).toBeVisible();
  await expect.element(files).not.toBeInTheDocument();
  await expect.element(query).toHaveFocus();
  await press("search files{Enter}");
  await expect.element(files).toBeVisible();
  await expect.element(palette).not.toBeInTheDocument();
});

test("while a picker is open, only the pickers' own shortcuts work", async () => {
  await showFiles(TWO);
  await press(PALETTE);
  await expect.element(query).toHaveFocus();
  await press("{ControlOrMeta>}b{/ControlOrMeta}");
  await press("{Escape}");
  await expect.element(palette).not.toBeInTheDocument();
  await expect.element(row("a.py")).toBeVisible();
});

test("find in file works from the sidebar, and only while a file is shown", async () => {
  await showFiles(TWO);
  await press(FIND);
  await row("a.py").click();
  await expect.element(page.getByRole("tree")).toHaveFocus();
  await expect.element(findField).not.toBeInTheDocument();
  await press(FIND);
  await expect.element(findField).toHaveFocus();
  await press("{Escape}");
  await expect.element(source("a.py")).toHaveFocus();
});

test("the source's actions work from the sidebar, at the cursor", async () => {
  const host = await showFiles(TWO);
  await row("a.py").click();
  await expect.element(source("a.py")).toBeVisible();
  await expect.element(page.getByRole("tree")).toHaveFocus();
  await press("{ControlOrMeta>}i{/ControlOrMeta}");
  await expect.element(page.getByText("class Client")).toBeVisible();
  await expect.element(source("a.py")).toHaveFocus();
  await button("Find usages").click();
  await expect
    .element(page.getByRole("complementary", { name: "Usages of one" }))
    .toBeVisible();
  expect(askedOf(host, "usages.find")).toHaveLength(1);
});

test("a held key runs its command once", async () => {
  const host = await showFiles(TWO);
  await row("a.py").click();
  await expect.element(source("a.py")).toBeVisible();
  await press("{Shift>}{F12>3/}{/Shift}");
  await expect.poll(() => askedOf(host, "usages.find")).toHaveLength(1);
});

async function jumpFromAToB(answers: Partial<LiveAnswers> = {}) {
  await showFiles(TWO, {
    "navigation.declaration": () => ({
      ok: true,
      value: [
        {
          place: { repository: shared.id, path: "b.py", line: 0, column: 0 },
          installedCopy: null,
          problem: null,
        },
      ],
    }),
    ...answers,
  });
  await row("a.py").click();
  await expect.element(source("a.py")).toBeVisible();
  await press("{F12}");
  await expect.element(source("b.py")).toHaveFocus();
}

test("Back works with no tab open, and the source takes the focus", async () => {
  await jumpFromAToB();
  shownTab.element().focus();
  await press("{Delete}");
  await expect.element(panel).not.toBeInTheDocument();
  await press(BACK);
  await expect.element(source("b.py")).toHaveFocus();
  await press(BACK);
  await expect.element(source("a.py")).toHaveFocus();
  await press(FORWARD);
  await expect.element(source("b.py")).toHaveFocus();
});

function runOn(platform: string): void {
  vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
  onTestFinished(() => void vi.restoreAllMocks());
}

/** A key as each layout reports it: by the letter it prints. */
function pressAs(init: KeyboardEventInit): boolean {
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  document.body.dispatchEvent(event);
  return event.defaultPrevented;
}

test.each([
  ["Dvorak", { key: "p", code: "KeyR", keyCode: 80 }, true],
  ["AZERTY", { key: "p", code: "KeyP", keyCode: 80 }, true],
  ["Russian", { key: "з", code: "KeyP", keyCode: 80 }, true],
  [
    "Dvorak, where P is on QWERTY",
    { key: "l", code: "KeyP", keyCode: 76 },
    false,
  ],
  ["an input method", { key: "Process", code: "KeyP", keyCode: 229 }, false],
])(
  "a shortcut is the letter printed on the key: %s",
  async (_name, key, works) => {
    runOn("MacIntel");
    await showFiles(TWO);
    expect(pressAs({ ...key, metaKey: true })).toBe(works);
    const files = page.getByRole("dialog", { name: "Search files" });
    if (works) await expect.element(files).toBeVisible();
    else await expect.element(files).not.toBeInTheDocument();
  },
);

const ARROWS = {
  back: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37, metaKey: true },
  forward: {
    key: "ArrowRight",
    code: "ArrowRight",
    keyCode: 39,
    metaKey: true,
  },
};

/** The key that prints a minus stands elsewhere on each layout. */
const minusAt = (code: string) => ({
  back: { key: "-", code, keyCode: 189 },
  forward: { key: "_", code, keyCode: 189, shiftKey: true },
});

test.each([
  ["every layout, by the arrows", ARROWS],
  ["U.S. and Russian, by the minus", minusAt("Minus")],
  ["French, by the minus", minusAt("Equal")],
  ["German, by the minus", minusAt("Slash")],
])("Back and Forward have keys on %s", async (_name, { back, forward }) => {
  runOn("MacIntel");
  await jumpFromAToB();
  expect(pressAs({ ...back, ctrlKey: true })).toBe(true);
  await expect.element(source("a.py")).toHaveFocus();
  expect(pressAs({ ...forward, ctrlKey: true })).toBe(true);
  await expect.element(source("b.py")).toHaveFocus();
});

test.each([
  ["MacIntel", "⌃⌘← or ⌃-", "Ctrl+CmdOrCtrl+Left"],
  ["Linux x86_64", "Ctrl+-", "Ctrl+-"],
])(
  "on %s, Back is told of with the keys it has there",
  async (platform, told, inMenu) => {
    runOn(platform);
    const menus: Params<"menu.show">[] = [];
    await jumpFromAToB({
      "menu.show": (menu) => {
        menus.push(menu);
        return { ok: true, value: undefined };
      },
    });
    await expect
      .element(button("Back"))
      .toHaveAttribute("title", `Back (${told})`);
    const back = menus.at(-1)?.commands.find(({ title }) => title === "Back");
    expect(back?.keys).toBe(inMenu);
    pressAs({ key: "p", keyCode: 80, ctrlKey: true, shiftKey: true });
    pressAs({ key: "p", keyCode: 80, metaKey: true, shiftKey: true });
    await expect.element(option(`Back, ${told}`)).toBeVisible();
  },
);

test("a shortcut takes exactly the keys it names", async () => {
  runOn("MacIntel");
  await jumpFromAToB();
  const { back } = ARROWS;
  const find = { key: "f", code: "KeyF", keyCode: 70, metaKey: true };
  expect(pressAs(back)).toBe(false);
  expect(pressAs({ ...back, ctrlKey: true, shiftKey: true })).toBe(false);
  expect(pressAs({ ...find, ctrlKey: true })).toBe(false);
  await expect.element(source("b.py")).toHaveFocus();
  expect(pressAs(find)).toBe(true);
});

test("the arrows with Control stay the system's where there is no Command key", async () => {
  runOn("Linux x86_64");
  await jumpFromAToB();
  expect(pressAs({ ...ARROWS.back, ctrlKey: true })).toBe(false);
  expect(pressAs({ ...ARROWS.back, ctrlKey: true, metaKey: false })).toBe(
    false,
  );
  await expect.element(source("b.py")).toHaveFocus();
});

test("the page tells the menu its commands, and runs what it is told", async () => {
  const told: Params<"menu.show">[] = [];
  const host = await showFiles(TWO, {
    "menu.show": (menu) => {
      told.push(menu);
      return { ok: true, value: undefined };
    },
  });
  await expect
    .poll(() =>
      told
        .at(-1)
        ?.commands.filter(({ id }) => /^(files|source\.find)/.test(id)),
    )
    .toEqual([
      {
        id: "files.search",
        title: "Search files",
        keys: "CmdOrCtrl+P",
        isEnabled: true,
      },
      {
        id: "source.find",
        title: "Find in file",
        keys: "CmdOrCtrl+F",
        isEnabled: false,
      },
    ]);
  expect(told.at(-1)?.page).toBe("main");
  host.tell("command.run", { page: "manage", id: "sidebar.toggle" });
  host.tell("command.run", { page: "main", id: "gone" });
  host.tell("command.run", { page: "main", id: "files.search" });
  await expect
    .element(page.getByRole("dialog", { name: "Search files" }))
    .toBeVisible();
  await press("{Escape}");
  await expect.element(page.getByRole("navigation")).toBeVisible();
  await row("a.py").click();
  await expect
    .poll(() => told.at(-1)?.commands.find(({ id }) => id === "source.find"))
    .toHaveProperty("isEnabled", true);
});

const showManage = (answers: Partial<LiveAnswers> = {}) => {
  const host = recordedHost({
    ...recorded,
    "workspace.list": () => workspaceList([services, tools]),
    ...answers,
  });
  show(<ManageWorkspaces host={host} />);
  return host;
};

test("every action of Manage Workspaces works from its palette", async () => {
  const host = showManage();
  await expect
    .element(page.getByRole("heading", { name: "Services" }))
    .toBeVisible();
  await choose("rename", "Rename workspace Services");
  await expect
    .element(page.getByLabelText("Rename the workspace"))
    .toHaveFocus();
  await press("{Escape}");
  await expect.element(button("Rename")).toHaveFocus();
  await choose("locate", "Locate svc-live…");
  await choose("remove shared", "Remove shared from the workspace");
  await choose("open", "Open workspace Services");
  expect(host.asked.slice(-3)).toEqual([
    ["workspace.locate", { repository: missingSvcLive.id }],
    ["workspace.drop", { repository: shared.id }],
    ["workspace.open", { workspace: services.id }],
  ]);
  await choose("new", "New workspace");
  await expect.element(page.getByLabelText("Name the workspace")).toHaveFocus();
});

test("the key that shows the commands of Manage Workspaces hides them", async () => {
  showManage();
  await press(PALETTE);
  await expect.element(query).toHaveFocus();
  await press(PALETTE);
  await expect.element(palette).not.toBeInTheDocument();
});

test("a new workspace takes the place of a rename, which doesn't come back", async () => {
  showManage();
  await button("Rename").click();
  await choose("new", "New workspace");
  await expect.element(page.getByLabelText("Name the workspace")).toHaveFocus();
  await press("{Escape}");
  await expect
    .element(page.getByRole("heading", { name: "Services" }))
    .toBeVisible();
});

test("while a question is open, no shortcut works, nor the menu", async () => {
  const host = showManage();
  await expect
    .element(page.getByRole("heading", { name: "Services" }))
    .toBeVisible();
  await choose("remove", "Remove workspace Services…");
  await expect.element(button("Cancel")).toHaveFocus();
  await press(PALETTE);
  host.tell("command.run", { page: "manage", id: "workspace.new" });
  await expect.element(palette).not.toBeInTheDocument();
  await press("{Escape}");
  await expect
    .element(page.getByRole("heading", { name: "Services" }))
    .toBeVisible();
});

test("a letter moves to the next workspace that starts with it", async () => {
  const more = { ...tools, id: crypto.randomUUID(), name: "Trials" };
  showApp({ "workspace.list": () => workspaceList([services, tools, more]) });
  await button("Workspace: Services").click();
  const item = (name: string) =>
    page
      .getByRole("menu")
      .getByRole("menuitemradio", { name: new RegExp(`^${name}`) });
  await expect.element(item("Services")).toHaveFocus();
  await press("t");
  await expect.element(item("Tools")).toHaveFocus();
  await press("T");
  await expect.element(item("Trials")).toHaveFocus();
  await press("t");
  await expect.element(item("Tools")).toHaveFocus();
  await press("x");
  await expect.element(item("Tools")).toHaveFocus();
  await press("{ControlOrMeta>}m{/ControlOrMeta}");
  await expect.element(item("Tools")).toHaveFocus();
  await press("m");
  await expect
    .element(page.getByRole("menuitem", { name: "Manage workspaces…" }))
    .toHaveFocus();
});

/** Answers a request late, and keeps what the menu is told meanwhile. */
function slowly(name: "workspace.switch" | "workspace.add") {
  const { promise, resolve } = Promise.withResolvers<void>();
  const menus: Params<"menu.show">[] = [];
  const answers: Partial<LiveAnswers> = {
    "menu.show": (menu) => {
      menus.push(menu);
      return { ok: true, value: undefined };
    },
    [name]: () => promise.then(() => ({ ok: true, value: null })),
  };
  const greyed = () =>
    menus
      .at(-1)
      ?.commands.filter(({ isEnabled }) => !isEnabled)
      .map(({ title }) => title);
  return { answers, greyed, answer: resolve };
}

const CHANGES = /workspace |workspaces|Trust|Add|add|Remove|remove|Locate/;
const changesListed = () => listed().filter((title) => CHANGES.test(title));

test("while a workspace opens, nothing else that would wait for it is offered", async () => {
  const rusty: Repository = { ...shared, languages: ["rust"], trusted: false };
  const { answers, greyed, answer } = slowly("workspace.switch");
  const host = showApp({
    ...answers,
    "workspace.list": () =>
      workspaceList([
        { ...services, repositories: [rusty, missingSvcLive] },
        tools,
      ]),
  });
  const waiting = [
    "Switch to workspace Tools",
    "Manage workspaces…",
    "Trust shared",
    "Locate svc-live or remove it from the workspace…",
  ];
  await expect.element(button("Workspace: Services")).toBeVisible();
  expect(greyed()).not.toEqual(expect.arrayContaining(["Trust shared"]));
  await choose("switch", "Switch to workspace Tools");
  await expect.poll(greyed).toEqual(expect.arrayContaining(waiting));
  await press(PALETTE);
  await expect.element(query).toHaveFocus();
  expect(changesListed()).toEqual([]);
  answer();
  await expect.poll(changesListed).toEqual(waiting);
  expect(greyed()).not.toEqual(expect.arrayContaining(["Trust shared"]));
  expect(askedOf(host, "workspace.switch")).toHaveLength(1);
});

test("while a workspace opens, the search leaves Manage Workspaces for later", async () => {
  const { answers, answer } = slowly("workspace.switch");
  const host = showApp({
    ...answers,
    "workspace.list": () => workspaceList([tools, services]),
  });
  await expect.element(button("Workspace: Tools")).toBeVisible();
  await choose("switch", "Switch to workspace Services");
  await press(FILES);
  const files = page.getByRole("dialog", { name: "Search files" });
  const manage = files.getByRole("button", { name: "Manage workspaces…" });
  await expect.element(manage).toBeDisabled();
  await manage.click({ force: true });
  await expect.element(files).toBeVisible();
  answer();
  await expect.element(manage).toBeEnabled();
  await manage.click();
  await expect.element(files).not.toBeInTheDocument();
  expect(askedOf(host, "workspace.manage")).toEqual([{}]);
});

test("while a folder is added, nothing that would wait for it is offered", async () => {
  const { answers, greyed, answer } = slowly("workspace.add");
  showManage(answers);
  await expect
    .element(page.getByRole("heading", { name: "Services" }))
    .toBeVisible();
  const waiting = [
    "Add a folder to Services…",
    "Open workspace Services",
    "Remove shared from the workspace",
    "Locate svc-live…",
    "Remove svc-live from the workspace",
  ];
  await choose("add folder", "Add a folder to Services…");
  await expect.poll(greyed).toEqual(waiting);
  for (const name of [
    "Choose a folder to add",
    "Open workspace",
    "Remove shared from the workspace",
    "Locate svc-live",
  ]) {
    await expect.element(button(name)).toBeDisabled();
  }
  await press(PALETTE);
  await expect.element(query).toHaveFocus();
  expect(listed()).toEqual([
    "New workspace",
    "Rename workspace Services",
    "Remove workspace Services…",
  ]);
  answer();
  await expect.poll(greyed).toEqual([]);
  expect(listed()).toEqual(expect.arrayContaining(waiting));
});
