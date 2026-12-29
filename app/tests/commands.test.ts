import { readdirSync, readFileSync } from "node:fs";
import type { MenuItemConstructorOptions } from "electron";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { parseSync, Visitor } from "vite";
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
import { toldApart } from "../ui/state/tabs.ts";
import { REAL_SYSTEM_MS } from "./support/limits.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

const repository = (name: string, more: Partial<Repository> = {}) => ({
  id: name,
  name,
  path: `/code/${name}`,
  shownPath: `/code/${name}`,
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
  isCancelable: false,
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
    onCloseTab: doing("close tab"),
    history: {
      canGoBack: true,
      canGoForward: true,
      goBack: doing("back"),
      goForward: doing("forward"),
    },
    onSwitchView: doing("switch view"),
    onFind: doing("find"),
    reader: {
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
    onAddFolder: doing("add"),
    onOpen: doing("open"),
    onLocate: doing("locate"),
    onRemoveFolder: doing("removeFolder"),
    ...changes,
  });
  return { did, commands };
}

const windows = { main: mainWindow, manage: manageWindow };

const keysOf = (commands: Command[]) =>
  commands.flatMap(({ keys, macKeys }) =>
    [keys, macKeys].flatMap((each) => each ?? []),
  );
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
  ..."QHM,`".split("").map((key) => `CmdOrCtrl+${key}`),
  ...["A", "C", "D", "G"].map((key) => `CmdOrCtrl+${key}`),
  "CmdOrCtrl+Shift+G",
  "CmdOrCtrl+Shift+L",
  "CmdOrCtrl+Alt+G",
  "F3",
  "Shift+F3",
  ...["Left", "Right"].flatMap((arrow) =>
    ["Ctrl", "Ctrl+Shift", "CmdOrCtrl", "CmdOrCtrl+Shift"].map(
      (held) => `${held}+${arrow}`,
    ),
  ),
];

test("no command takes a shortcut of macOS or of the source", () => {
  const keys = Object.values(windows).flatMap((open) =>
    keysOf(open().commands),
  );
  expect(keys.filter((each) => TAKEN.includes(each))).toEqual([]);
  expect(keys).toContain("CmdOrCtrl+Shift+P");
  expect(keys).toContain("Ctrl+CmdOrCtrl+Left");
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
    ["Switch between page and source", ["switch view"]],
    ["Back", ["back"]],
    ["Forward", ["forward"]],
    ["Close tab", ["close tab"]],
    ["Build the model of api", ["build", "api"]],
    ["Show how the build of api went", ["show build", "api"]],
    ["Build the model of web", ["build", "web"]],
    ["Show how the build of web went", ["show build", "web"]],
    ["Show or hide the problems of the model", ["problems"]],
    ["Show or hide the sidebar", ["sidebar"]],
    ["Switch to workspace Tools", ["open", "tools"]],
    ["Manage workspaces…", ["manage"]],
    ["Trust engine", ["trust", "engine"]],
    ["Locate gone or remove it from the workspace…", ["manage", "gone"]],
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
    ["Add a folder to Services…", ["add", "services"]],
    ["Open workspace Services", ["open", "services"]],
    ["New workspace", ["new"]],
    ["Rename workspace Services", ["rename"]],
    ["Remove workspace Services…", ["remove"]],
    ["Remove api from the workspace", ["removeFolder", "api"]],
    ["Remove web from the workspace", ["removeFolder", "web"]],
    ["Remove engine from the workspace", ["removeFolder", "engine"]],
    ["Locate gone…", ["locate", "gone"]],
    ["Remove gone from the workspace", ["removeFolder", "gone"]],
  ]);
});

test("what can't be done now is disabled, and does nothing", () => {
  const bare = mainWindow({
    shown: undefined,
    onSwitchView: undefined,
    onFind: undefined,
    reader: null,
    installedCopy: undefined,
    onToggleSidebar: () => {},
    onCloseTab: undefined,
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
    "Switch between page and source",
    "Back",
    "Forward",
    "Close tab",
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
    "Locate gone or remove it from the workspace…",
  ]);
  expect(disabled(manageWindow({ isBusy: true }).commands)).toEqual([
    "Add a folder to Services…",
    "Open workspace Services",
    "Remove api from the workspace",
    "Remove web from the workspace",
    "Remove engine from the workspace",
    "Locate gone…",
    "Remove gone from the workspace",
  ]);
});

test("a repository that is trusted isn't offered to be trusted again", () => {
  const trusted = { ...engine, trusted: true };
  const shown = { ...services, repositories: [trusted] };
  const titles = mainWindow({ shown }).commands.map(({ title }) => title);
  expect(titles).toContain("Restart Rust in engine");
  expect(titles).not.toContain("Trust engine");
});

test("a build is canceled only once that counts, and shown once there is one", () => {
  const canceled = {
    path: "/code/api",
    id: "1",
    end: { kind: "canceled" as const },
  };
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
  expect(buildOf({ isBusy: true, isCancelable: true })).toContainEqual([
    cancel,
    true,
  ]);
});

/**
 * What the handlers in `ui` do, but for a button that runs its command. Each is
 * a part of the control or the message that it stands in: choosing, moving,
 * showing or closing it, or asking again for what it couldn't show. The few that
 * run a command do something of their own around it.
 */
const PARTS: Record<string, string[]> = {
  "app.tsx": ["viewState.closeNotice"],
  // The build that runs can't be canceled again, and a double click counts once.
  "build.tsx": ["() => {}", "onFirstClick(command.run)"],
  "choices.tsx": ["() => onChoose(each)"],
  // What the button is given, which is looked at where it is given.
  "icon-button.tsx": ["(event) => props.disabled || props.onClick(event)"],
  // Trust is a command too where it is of use without the message.
  "libraries.tsx": [
    "() => { if (!open) libraries.list(id); libraries.toggle(id); }",
    "onList",
    "onTrust",
  ],
  "links.tsx": ["() => onLead(to)", "find"],
  // A form's and a question's own buttons and keys.
  "manage.tsx": [
    "managed.create",
    "props.onChoose",
    "rename",
    "submit",
    "() => props.dialogRef.current?.close()",
    "submit",
    '({ key }) => key === "Escape" && props.onCancel?.()',
    "(event) => setName(event.target.value)",
    "props.onCancel",
  ],
  "markdown.tsx": [
    "page && (({ currentTarget }) => tellPlace(currentTarget))",
    "() => focusOn(backId(note, use))",
    "() => focusOn(markId(note, use))",
  ],
  "menu.tsx": [
    "moveFocus",
    '(event) => event.key === "Tab" && event.preventDefault()',
  ],
  // The first closes the search and runs its command.
  "name-search.tsx": [
    "() => { if (!manage.isEnabled) return; onClose(); manage.run(); }",
    "() => trust(problem)",
    "() => restart(problem, failed)",
    "onAgain",
  ],
  // A folder is added only where the user sees its whole path.
  "outside-libraries.tsx": ["onFirstClick(props.onAdd)"],
  "picker.tsx": [
    "picking.press",
    '({ target }) => { const row = (target as Element).closest<HTMLElement>("[data-row]"); picking.choose(items[Number(row?.dataset.row)]); }',
    "(event) => picking.type(event.target.value)",
    "picking.waitNoMore",
    "waitNoMore",
    "(event) => event.preventDefault()",
  ],
  "problem.tsx": ["onClick"],
  "row-list.tsx": [
    "move",
    "(event) => { event.preventDefault(); event.currentTarget.focus({ preventScroll: true }); }",
    '(event: MouseEvent) => { const row = (event.target as Element).closest<HTMLElement>( "[data-row]", ); if (row) onOpen(Number(row.dataset.row)); }',
  ],
  "servers.tsx": ["onToggle", "again"],
  "side-panel.tsx": [
    '(event) => event.key === "Escape" && onClose()',
    "onClose",
  ],
  "sidebar.tsx": [
    "props.onToggle",
    "() => { files.refresh(id); links.find(); }",
  ],
  "source-tabs.tsx": [
    "() => read(tab)",
    "() { if (onTrust(untrusted)) forget(); }",
    "forget",
  ],
  // Runs its command, or keeps the menu open while that is disabled.
  "switcher.tsx": [
    "(event: MouseEvent) { if (isEnabled) run(); else event.preventDefault(); }",
  ],
  "tabs.tsx": [
    "() => props.onSelect(id)",
    "() => props.onSelect(id)",
    "() => props.onKeep(id)",
    "press",
    "() => props.onClose(id)",
  ],
  "tree.tsx": [
    '(event) => { if (event.target.matches(":focus-visible")) revealActive(tree); }',
    "(event) => { event.preventDefault(); event.currentTarget.focus({ preventScroll: true }); }",
    '(event: KeyboardEvent) { if (isShortcut(event)) return; const row = rows[active] as Row; const turn = row.open ? "ArrowLeft" : "ArrowRight"; if (event.key === "Enter" || event.key === " ") { reach(row); use(row, event.key === "Enter"); } else if (row.kind === "folder" && event.key === turn) { reach(row); onToggle(row); } else { const next = rows[rowAfterKey(rows, active, event.key) ?? -1]; if (!next) return; reach(next); } event.preventDefault(); }',
    "(event: MouseEvent) { const row = rowUnder(event); if (!row) return; reach(row); use(row, false); }",
    '(event: MouseEvent) { const row = rowUnder(event); if (row?.kind === "file") onOpen(row.path, true); }',
  ],
  "usages.tsx": ["onAgain"],
  "workspaces.tsx": ["props.onRetry"],
};
const ui = new URL("../ui/", import.meta.url);

/** Whoever is given one of these passes it on to an element. */
const PRESS = /^on(Click|DoubleClick|Submit|(Key|Mouse|Pointer|Touch)\w+)$/;

/** What each event of an element does, and what a component does on a press. */
function handlersIn(name: string, source: string): string[] {
  const { program, errors } = parseSync(name, source);
  expect(errors).toEqual([]);
  const found: string[] = [];
  const add = ({ start, end }: { start: number; end: number }) =>
    found.push(source.slice(start, end).replaceAll(/\s+/g, " "));
  new Visitor({
    JSXOpeningElement({ name: tag, attributes }) {
      const isElement = tag.type === "JSXIdentifier" && /^[a-z]/.test(tag.name);
      for (const each of attributes) {
        if (each.type !== "JSXAttribute") continue;
        const event = String(each.name.name);
        const isHandler = isElement
          ? /^on[A-Z]/.test(event)
          : PRESS.test(event);
        if (isHandler && each.value?.type === "JSXExpressionContainer") {
          add(each.value.expression);
        }
      }
    },
    ObjectExpression({ properties }) {
      for (const each of properties) {
        if (each.type !== "Property" || each.key.type !== "Identifier")
          continue;
        if (PRESS.test(each.key.name)) add(each.value);
      }
    },
  }).visit(program);
  return found;
}

/** How a button runs the command that it asked for with `useCommand`. */
const RUNS = ["run", "isEnabled ? run : undefined"];

function strayPresses(name: string, source: string): string[] {
  const hasCommand = /const \{[^}]*\brun \} = useCommand\(/.test(source);
  return handlersIn(name, source).filter(
    (each) =>
      !(hasCommand && RUNS.includes(each)) &&
      !/^commandOf\([^()]*\)\.run$/.test(each),
  );
}

test.each([
  [
    "a stray handler that runs something",
    "<button onClick={() => open.run()} />",
  ],
  ["another object's run", "<button onClick={open.run} />"],
  [
    "more than a command's run",
    '<button onClick={() => { commandOf("workspace.new").run(); start(); }} />',
  ],
  ["a press by another name", "<div onPointerDown={start} />"],
  ["a press given to a component", "<IconButton onDoubleClick={start} />"],
  ["a press in an object", "<Problem buttons={[{ onClick: start }]} />"],
  ["a press in a method", "<button {...{ onClick() { start(); } }} />"],
])("an action that isn't a command is found: %s", (_name, source) => {
  expect(strayPresses("sample.tsx", source)).toHaveLength(1);
});

test("every button's action is a command, or a part of its control", () => {
  const found = readdirSync(ui)
    .filter((name) => name.endsWith(".tsx"))
    .map((name) => {
      const source = readFileSync(new URL(name, ui), "utf8");
      return [name, strayPresses(name, source)] as const;
    })
    .filter(([, strays]) => strays.length > 0);
  expect(Object.fromEntries(found)).toEqual(PARTS);
});

function menuOn(
  platform: string,
  isPackaged: boolean,
  page: "main" | "manage" = "main",
) {
  vi.spyOn(process, "platform", "get").mockReturnValue(platform as "darwin");
  onTestFinished(() => void vi.restoreAllMocks());
  const ran: string[] = [];
  const template = menuTemplate({
    page,
    commands: [
      { id: "a", title: "Search R&D", keys: "CmdOrCtrl+P", isEnabled: true },
      { id: "b", title: "Go", keys: null, isEnabled: false },
    ],
    isPackaged,
    onRun: (id) => ran.push(id),
    onZoom: (to) => ran.push(to),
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

const SHIFTED = { role: "close", accelerator: "CmdOrCtrl+Shift+W" };
const PLAIN = { role: "close", accelerator: "CmdOrCtrl+W" };

test.each([
  ["darwin", "main", [{ ...SHIFTED, visible: true }]],
  ["linux", "main", [{ ...SHIFTED, visible: true }, { role: "quit" }]],
  [
    "darwin",
    "manage",
    [
      { ...PLAIN, visible: true },
      { ...SHIFTED, visible: false },
    ],
  ],
  [
    "linux",
    "manage",
    [
      { ...PLAIN, visible: true },
      { ...SHIFTED, visible: false },
      { role: "quit" },
    ],
  ],
] as const)(
  "on %s, only the keys of the %s window close it",
  (platform, page, file) => {
    const { template } = menuOn(platform, true, page);
    const submenuOf = (role: string) =>
      template.find((each) => each.role === role)?.submenu;
    expect(submenuOf("fileMenu")).toEqual(file);
    // The one that Electron fills in closes a window too, but on macOS.
    expect(submenuOf("windowMenu")).toEqual(
      platform === "darwin"
        ? undefined
        : [{ role: "minimize" }, { role: "zoom" }],
    );
  },
);

const ZOOM = ["Actual Size", "Zoom In", "Zoom Out", "separator"];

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
    const named = itemsOf("View").map(
      ({ role, type, label }) => role ?? type ?? label,
    );
    expect(named).toEqual([...developer, ...ZOOM, "togglefullscreen"]);
  },
);

test("the zoom has the shortcuts it has everywhere", () => {
  const { ran, itemsOf } = menuOn("darwin", true);
  const items = itemsOf("View").slice(0, 3);
  expect(items.map(({ accelerator }) => accelerator)).toEqual([
    "CommandOrControl+0",
    "CommandOrControl+Plus",
    "CommandOrControl+-",
  ]);
  for (const { click } of items) click?.({} as never, undefined, {} as never);
  expect(ran).toEqual(["reset", "in", "out"]);
});

test("repositories and workspaces of the same name are told apart", () => {
  const twin = (path: string) => repository("api", { id: path, path });
  const { commands } = mainWindow({
    shown: {
      ...tools,
      repositories: toldApart([twin("/one/api"), twin("/two/api")]),
    },
    workspaces: [
      { ...services, id: "1" },
      { ...services, id: "2", repositories: [engine] },
    ],
  });
  const titles = commands.map(({ title }) => title);
  expect(titles).toEqual(
    expect.arrayContaining([
      "Build the model of one/api",
      "Build the model of two/api",
      "Switch to workspace Services (4 folders)",
      "Switch to workspace Services (1 folder)",
    ]),
  );
  const missing = { ...twin("/two/api"), state: "missing" as const };
  const repositories = [twin("/one/api"), missing];
  const manage = manageWindow({ workspace: { ...services, repositories } });
  expect(manage.commands.map(({ title }) => title)).toEqual(
    expect.arrayContaining([
      "Remove one/api from the workspace",
      "Locate two/api…",
      "Remove two/api from the workspace",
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
        repository: "removed",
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
