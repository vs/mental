import { readdirSync, readFileSync } from "node:fs";
import type { MenuItemConstructorOptions } from "electron";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { expect, onTestFinished, test, vi } from "vitest";
import type { Repository, Workspace } from "../host/contract.ts";
import { menuTemplate } from "../desktop/menu.ts";
import { useCommand } from "../ui/command-button.tsx";
import {
  type Command,
  type MainState,
  type ManageState,
  mainCommands,
  manageCommands,
} from "../ui/commands.ts";

const repository = (name: string, more: Partial<Repository> = {}) => ({
  id: name,
  name,
  path: `/code/${name}`,
  languages: ["python" as const],
  state: "present" as const,
  trusted: false,
  ...more,
});
const engine = repository("engine", { languages: ["rust"] });
const gone = repository("gone", { languages: [], state: "missing" });
const services: Workspace = {
  id: "services",
  name: "Services",
  repositories: [repository("api"), repository("web"), engine, gone],
};
const tools: Workspace = { id: "tools", name: "Tools", repositories: [] };

const idle = {
  build: undefined,
  isBusy: false,
  isCanceling: false,
  refusal: undefined,
};
const place = { repository: "api", path: "api.py", line: 0, column: 0 };

function recorder() {
  const did: unknown[][] = [];
  const doing =
    (name: string) =>
    (...about: unknown[]) => {
      did.push([name, ...about]);
    };
  return { did, doing };
}

/** The main window with everything in it, and what its commands did. */
function mainWindow(changes: Partial<MainState> = {}) {
  const { did, doing } = recorder();
  const state: MainState = {
    workspaces: [services, tools],
    shown: services,
    isBusy: false,
    onOpen: doing("open"),
    onManage: (at) => did.push(at === undefined ? ["manage"] : ["manage", at]),
    onTrust: ({ name }) => did.push(["trust", name]),
    onPick: doing("pick"),
    onToggleSidebar: doing("sidebar"),
    history: {
      canGoBack: true,
      canGoForward: true,
      goBack: doing("back"),
      goForward: doing("forward"),
    },
    reader: {
      find: doing("find"),
      jump: doing("jump"),
      findUsages: doing("usages"),
      showSignature: doing("signature"),
    },
    installedCopy: place,
    onGoTo: doing("go to"),
    builds: {
      stateOf: () => idle,
      start: ({ name }) => did.push(["build", name]),
      cancel: ({ name }) => did.push(["cancel", name]),
      show: ({ name }) => did.push(["show build", name]),
      toggle: doing("problems"),
    },
    servers: {
      statuses: [
        {
          repository: "engine",
          language: "rust",
          state: "failed",
          problem: {
            message: "It ended.",
            command: null,
            said: null,
            asksProgram: true,
          },
        },
      ],
      restart: doing("restart"),
      pick: doing("pick program"),
    },
    ...changes,
  };
  return { did, commands: mainCommands(state) };
}

function manageWindow(changes: Partial<ManageState> = {}) {
  const { did, doing } = recorder();
  const commands = manageCommands({
    workspace: services,
    isRenaming: false,
    isBusy: false,
    onShowCommands: doing("commands"),
    onNew: doing("new"),
    onRename: doing("rename"),
    onRemove: doing("remove"),
    onLink: doing("link"),
    onOpen: doing("open"),
    onLocate: doing("locate"),
    onUnlink: doing("unlink"),
    ...changes,
  });
  return { did, commands };
}

const windows = { main: mainWindow, manage: manageWindow };

const keysOf = (commands: Command[]) =>
  commands.flatMap(({ keys }) => keys ?? []);
const disabled = (commands: Command[]) =>
  commands.flatMap(({ title, isEnabled }) => (isEnabled ? [] : [title]));

function runAll({ did, commands }: ReturnType<typeof mainWindow>) {
  return commands.map(({ title, run }) => {
    did.length = 0;
    run();
    return [title, ...did];
  });
}

test.each(Object.entries(windows))(
  "no two commands of the %s window share a shortcut, a title or an id",
  (_name, open) => {
    const { commands } = open();
    for (const each of [
      keysOf(commands),
      commands.map(({ title }) => title),
      commands.map(({ id }) => id),
    ]) {
      expect(each).toEqual([...new Set(each)]);
    }
  },
);

/** macOS's own, and those the source has: to search on, and to select. */
const TAKEN = [
  ..."QWHM,`".split("").map((key) => `CmdOrCtrl+${key}`),
  ...["A", "C", "D", "G"].map((key) => `CmdOrCtrl+${key}`),
  "CmdOrCtrl+Shift+G",
  "CmdOrCtrl+Shift+L",
  "CmdOrCtrl+Alt+G",
  "F3",
  "Shift+F3",
];

test("no command takes a shortcut of macOS or of the source", () => {
  const keys = Object.values(windows).flatMap((open) =>
    keysOf(open().commands),
  );
  expect(keys.filter((each) => TAKEN.includes(each))).toEqual([]);
  expect(keys).toContain("CmdOrCtrl+Shift+P");
});

test("each command of the main window does what its title says", () => {
  expect(runAll(mainWindow())).toEqual([
    ["Show all commands", ["pick", "commands"]],
    ["Search files", ["pick", "files"]],
    ["Search symbols", ["pick", "symbols"]],
    ["Find in file", ["find"]],
    ["Go to declaration", ["jump"]],
    ["Find usages", ["usages"]],
    ["Show signature", ["signature"]],
    ["Open the installed copy", ["go to", place]],
    ["Back", ["back"]],
    ["Forward", ["forward"]],
    ["Build the model of api", ["build", "api"]],
    ["Show how the build of api went", ["show build", "api"]],
    ["Build the model of web", ["build", "web"]],
    ["Show how the build of web went", ["show build", "web"]],
    ["Show or hide the problems of the model", ["problems"]],
    ["Show or hide the sidebar", ["sidebar"]],
    ["Switch to workspace Tools", ["open", "tools"]],
    ["Manage workspaces…", ["manage"]],
    ["Trust engine", ["trust", "engine"]],
    ["Locate or unlink gone…", ["manage", "gone"]],
    [
      "Restart Rust in engine",
      ["restart", { repository: "engine", language: "rust" }],
    ],
    [
      "Pick another program for Rust in engine…",
      ["pick program", { repository: "engine", language: "rust" }],
    ],
  ]);
});

test("each command of Manage Workspaces does what its title says", () => {
  expect(runAll(manageWindow())).toEqual([
    ["Show all commands", ["commands"]],
    ["Link a folder to Services…", ["link", "services"]],
    ["Open workspace Services", ["open", "services"]],
    ["New workspace", ["new"]],
    ["Rename workspace Services", ["rename"]],
    ["Remove workspace Services…", ["remove"]],
    ["Unlink api", ["unlink", "api"]],
    ["Unlink web", ["unlink", "web"]],
    ["Unlink engine", ["unlink", "engine"]],
    ["Locate gone…", ["locate", "gone"]],
    ["Unlink gone", ["unlink", "gone"]],
  ]);
});

test("what can't be done now is disabled, and does nothing", () => {
  const bare = mainWindow({
    shown: undefined,
    reader: null,
    installedCopy: undefined,
    onToggleSidebar: () => {},
    history: {
      canGoBack: false,
      canGoForward: false,
      goBack: () => {},
      goForward: () => {},
    },
    builds: {
      stateOf: () => idle,
      start: () => {},
      cancel: () => {},
      show: () => {},
      toggle: undefined,
    },
  });
  expect(disabled(bare.commands)).toEqual([
    "Find in file",
    "Go to declaration",
    "Find usages",
    "Show signature",
    "Open the installed copy",
    "Back",
    "Forward",
    "Show or hide the problems of the model",
    "Show or hide the sidebar",
  ]);
  for (const { isEnabled, run } of bare.commands) if (!isEnabled) run();
  expect(bare.did).toEqual([]);
  expect(disabled(manageWindow({ isRenaming: true }).commands)).toEqual([
    "Rename workspace Services",
    "Remove workspace Services…",
  ]);
  expect(manageWindow({ workspace: undefined }).commands).toHaveLength(1);
});

test("what asks for a change of the workspaces waits for the one under way", () => {
  expect(disabled(mainWindow({ isBusy: true }).commands)).toEqual([
    "Show how the build of api went",
    "Show how the build of web went",
    "Switch to workspace Tools",
    "Manage workspaces…",
    "Trust engine",
    "Locate or unlink gone…",
  ]);
  expect(disabled(manageWindow({ isBusy: true }).commands)).toEqual([
    "Link a folder to Services…",
    "Open workspace Services",
    "Unlink api",
    "Unlink web",
    "Unlink engine",
    "Locate gone…",
    "Unlink gone",
  ]);
});

test("a build is canceled only once it runs, and shown once there is one", () => {
  const running = { path: "/code/api", id: "1", end: null };
  const canceled = { ...running, end: { kind: "canceled" as const } };
  const buildOf = (changes: object) => {
    const { builds } = { builds: { ...idle, ...changes } };
    const { did, commands } = mainWindow({
      workspaces: [services],
      shown: { ...services, repositories: [repository("api")] },
      builds: {
        stateOf: () => builds as never,
        start: () => did.push(["build"]),
        cancel: () => did.push(["cancel"]),
        show: () => {},
        toggle: undefined,
      },
    });
    const about = commands.filter(({ id }) => id.startsWith("build."));
    about[0]?.run();
    return [...about.map(({ title, isEnabled }) => [title, isEnabled]), ...did];
  };
  const build = "Build the model of api";
  const cancel = "Cancel the build of api";
  const show = "Show how the build of api went";
  expect(buildOf({})).toEqual([[build, true], [show, false], ["build"]]);
  expect(buildOf({ refusal: {} })).toContainEqual([show, true]);
  expect(buildOf({ build: canceled })).toContainEqual([show, true]);
  expect(buildOf({ build: canceled, isBusy: true })).toEqual([
    [cancel, false],
    [show, true],
    ["cancel"],
  ]);
  expect(buildOf({ build: running, isBusy: true })).toContainEqual([
    cancel,
    true,
  ]);
  expect(
    buildOf({ build: running, isBusy: true, isCanceling: true }),
  ).toContainEqual([cancel, false]);
});

/**
 * What presses do that isn't an action of the window. Each is a part of the
 * control or the message that it stands in: choosing, showing or closing it, or
 * asking again for what it couldn't show.
 */
const PARTS: Record<string, string[]> = {
  // The build that runs can't be canceled again.
  "build.tsx": ["() => {}"],
  "choices.tsx": ["() => onChoose(each)"],
  // What the button is given, which is looked at where it is given.
  "icon-button.tsx": ["(event) => props.disabled || props.onClick(event)"],
  // Trust is a command too where it is of use without the message.
  "libraries.tsx": [
    "() => { if (!open) libraries.list(id); libraries.toggle(id); }",
    "onList",
    "onTrust",
  ],
  "links.tsx": ["find"],
  // A form's and a question's own buttons.
  "manage.tsx": [
    "managed.create",
    "props.onChoose",
    "rename",
    "submit",
    "() => props.dialogRef.current?.close()",
    "submit",
    "props.onCancel",
  ],
  "name-search.tsx": ["trust", "() => restart(problem, failed)", "onAgain"],
  "picker.tsx": [
    '({ target }) => { const row = (target as Element).closest<HTMLElement>("[data-row]"); picking.choose(items[Number(row?.dataset.row)]); }',
  ],
  "problem.tsx": ["onClick"],
  "row-list.tsx": [
    '(event: MouseEvent) => { const row = (event.target as Element).closest<HTMLElement>( "[data-row]", ); if (row) onOpen(Number(row.dataset.row)); }',
  ],
  "servers.tsx": ["() => setIsOpen(!isOpen)", "again"],
  "side-panel.tsx": ["onClose"],
  "sidebar.tsx": [
    "props.onToggle",
    "() => { files.refresh(id); links.find(); }",
  ],
  "source-tabs.tsx": [
    "() => read(tab)",
    "() { onTrust(untrusted); forget(); }",
    "forget",
  ],
  "tabs.tsx": ["() => props.onSelect(id)", "() => props.onClose(id)"],
  "tree.tsx": [
    "(event: MouseEvent) { const row = rowUnder(event); if (!row) return; reach(row); use(row, false); }",
  ],
  "usages.tsx": ["onAgain"],
  "workspaces.tsx": ["props.onRetry"],
};

const ui = new URL("../ui/", import.meta.url);

/** What `onClick` and `onSubmit` are set to, up to the bracket that ends it. */
function pressesIn(source: string): string[] {
  const starts = source.matchAll(
    /\bon(Click|Submit)(=\{|: |(?=\([^)]*\) \{))/g,
  );
  return [...starts].map(({ index, 0: { length } }) => {
    const rest = source.slice(index + length);
    let depth = 0;
    const end = [...rest].findIndex((sign) => {
      if ("([{".includes(sign)) depth += 1;
      if (")]}".includes(sign)) depth -= 1;
      return depth < 0 || (depth === 0 && ",;".includes(sign));
    });
    return rest.slice(0, end).replaceAll(/\s+/g, " ").trim();
  });
}

const isCommand = (press: string) => /\brun\b/.test(press);
const isType = (press: string) => press.endsWith("=> void");

test("every button's action is a command, or a part of its control", () => {
  const found = readdirSync(ui)
    .filter((name) => name.endsWith(".tsx"))
    .map((name) => {
      const presses = pressesIn(readFileSync(new URL(name, ui), "utf8"));
      return [
        name,
        presses.filter((press) => !isCommand(press) && !isType(press)),
      ] as const;
    })
    .filter(([, presses]) => presses.length > 0);
  expect(Object.fromEntries(found)).toEqual(PARTS);
});

function menuOn(platform: string, isPackaged: boolean) {
  vi.spyOn(process, "platform", "get").mockReturnValue(platform as "darwin");
  onTestFinished(() => void vi.restoreAllMocks());
  const ran: string[] = [];
  const template = menuTemplate({
    commands: [
      { id: "a", title: "Search R&D", keys: "CmdOrCtrl+P", isEnabled: true },
      { id: "b", title: "Go", keys: null, isEnabled: false },
    ],
    isPackaged,
    onRun: (id) => ran.push(id),
  });
  const itemsOf = (label: string) =>
    template.find((each) => each.label === label)
      ?.submenu as MenuItemConstructorOptions[];
  return { ran, template, itemsOf };
}

test("the menu shows each command with its shortcut, and runs it", () => {
  const { ran, itemsOf } = menuOn("darwin", true);
  const [search, go] = itemsOf("Commands");
  expect(search).toEqual({
    label: "Search R&&D",
    enabled: true,
    click: expect.any(Function),
    accelerator: "CmdOrCtrl+P",
    registerAccelerator: false,
  });
  expect(go).toEqual({
    label: "Go",
    enabled: false,
    click: expect.any(Function),
  });
  search?.click?.({} as never, undefined, {} as never);
  expect(ran).toEqual(["a"]);
});

const ZOOM = ["resetZoom", "zoomIn", "zoomOut", "separator"];

test.each([
  ["darwin", true, ["appMenu"], []],
  ["darwin", false, ["appMenu"], ["reload", "toggleDevTools", "separator"]],
  ["linux", true, [], []],
])(
  "the menu on %s keeps what the default one has, packaged: %s",
  (platform, isPackaged, app, developer) => {
    const { template, itemsOf } = menuOn(platform, isPackaged);
    expect(template.map(({ role, label }) => role ?? label)).toEqual([
      ...app,
      "fileMenu",
      "editMenu",
      "Commands",
      "View",
      "windowMenu",
    ]);
    expect(itemsOf("View").map(({ role, type }) => role ?? type)).toEqual([
      ...developer,
      ...ZOOM,
      "togglefullscreen",
    ]);
  },
);

test("repositories and workspaces of the same name are told apart", () => {
  const twin = (path: string) => repository("api", { id: path, path });
  const { commands } = mainWindow({
    shown: { ...tools, repositories: [twin("/one/api"), twin("/two/api")] },
    workspaces: [
      { ...services, id: "1" },
      { ...services, id: "2", repositories: [engine] },
    ],
  });
  const titles = commands.map(({ title }) => title);
  expect(titles).toEqual(
    expect.arrayContaining([
      "Build the model of /one/api",
      "Build the model of /two/api",
      "Switch to workspace Services (4 folders)",
      "Switch to workspace Services (1 folder)",
    ]),
  );
});

const Stray = () => useCommand("none").title;

test("a button for a command that its window doesn't have fails", () => {
  expect(() => renderToString(createElement(Stray))).toThrow("no command none");
});

test("a server is a command only while it has a problem", () => {
  const status = { language: "rust" as const, state: "failed" as const };
  const problem = { message: "", command: null, said: null };
  const servers = (statuses: MainState["servers"]["statuses"]) =>
    mainWindow({ servers: { statuses, restart: () => {}, pick: () => {} } })
      .commands.map(({ id }) => id)
      .filter((id) => id.startsWith("server."));
  expect(
    servers([
      { ...status, repository: "engine", problem: null },
      {
        ...status,
        repository: "unlinked",
        problem: { ...problem, asksProgram: true },
      },
      {
        ...status,
        repository: "api",
        problem: { ...problem, asksProgram: false },
      },
    ]),
  ).toEqual(["server.restart:api:rust"]);
});
