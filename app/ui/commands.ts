import type {
  Build,
  Params,
  Place,
  Repository,
  ServerStatus,
  Workspace,
} from "../host/contract.ts";
import { toldApart } from "./state/tabs.ts";
import { folderCount, LANGUAGE_NAMES } from "./wording.ts";

/** An action of a window, for its buttons, its keys, the palette and the menu. */
export interface Command {
  /** The same thing acted on the same way has the same one. */
  id: string;
  title: string;
  /** As Electron writes them: `CmdOrCtrl` is Cmd on macOS and Ctrl elsewhere. */
  keys: string | null;
  /** Another shortcut on macOS, for `keys` that some keyboard layouts lack. */
  macKeys?: string | undefined;
  isEnabled: boolean;
  run(): void;
}

/** The source says them too, where it has no name to show one of. */
export const SIGNATURE_KEYS = "CmdOrCtrl+I";

/** What each picker lists, and the command that opens and closes it. */
export const PICKERS = {
  commands: "commands.show",
  files: "files.search",
  symbols: "symbols.search",
} as const;

export type Picked = keyof typeof PICKERS;

/** What the source view does at its cursor. */
export interface Reader {
  find(): void;
  jump(): void;
  findUsages(): void;
  showSignature(): void;
}

export interface MainState {
  workspaces: Workspace[];
  shown: Workspace | undefined;
  /** A change of the workspaces is under way, and another one would be dropped. */
  isBusy: boolean;
  onOpen(workspace: string): void;
  /** Opens Manage Workspaces, at a repository if one is given. */
  onManage(repository?: string): void;
  onTrust(repository: Repository): void;
  onPick(what: Picked): void;
  onToggleSidebar(): void;
  /** None while no tab is open. */
  onCloseTab: (() => void) | undefined;
  history: {
    canGoBack: boolean;
    canGoForward: boolean;
    goBack(): void;
    goForward(): void;
  };
  /** Only for a file that can show as a page and as its source. */
  onSwitchView: (() => void) | undefined;
  /** None while no tab shows a text, as its page or its source. */
  onFind: (() => void) | undefined;
  /** Only while a tab shows a file's source. */
  reader: Omit<Reader, "find"> | null;
  /** Of the declaration in front, if it was found through one. */
  installedCopy: Place | null | undefined;
  onGoTo(place: Place): void;
  builds: Builds;
  servers: {
    statuses: ServerStatus[];
    restart(server: Params<"servers.restart">): void;
    pick(server: Params<"servers.restart">): void;
  };
}

interface Builds {
  stateOf(repository: Repository): {
    build: Build | undefined;
    isBusy: boolean;
    isCancelable: boolean;
    refusal: unknown;
  };
  start(repository: Repository): void;
  cancel(repository: Repository): void;
  show(repository: Repository): void;
  /** None while there is nothing to show. */
  toggle: (() => void) | undefined;
}

/** In the order of the palette and the menu. */
export function mainCommands(state: MainState): Command[] {
  const repositories = state.shown?.repositories ?? [];
  return [
    ...pickerCommands(state.onPick),
    ...readerCommands(state),
    {
      id: "view.switch",
      title: "Switch between page and source",
      keys: "CmdOrCtrl+E",
      isEnabled: state.onSwitchView !== undefined,
      run: () => state.onSwitchView?.(),
    },
    ...historyCommands(state.history),
    {
      id: "tab.close",
      title: "Close tab",
      keys: "CmdOrCtrl+W",
      isEnabled: state.onCloseTab !== undefined,
      run: () => state.onCloseTab?.(),
    },
    ...repositories.flatMap((each) => buildCommands(state.builds, each)),
    {
      id: "problems.toggle",
      title: "Show or hide the problems of the model",
      keys: "CmdOrCtrl+J",
      isEnabled: state.builds.toggle !== undefined,
      run: () => state.builds.toggle?.(),
    },
    {
      id: "sidebar.toggle",
      title: "Show or hide the sidebar",
      keys: "CmdOrCtrl+B",
      isEnabled: state.shown !== undefined,
      run: state.onToggleSidebar,
    },
    ...workspaceCommands(state),
    ...repositories.flatMap((each) => repositoryCommands(state, each)),
    ...serverCommands(state.servers, repositories),
  ];
}

function pickerCommands(onPick: MainState["onPick"]): Command[] {
  const search = { isEnabled: true };
  return [
    showCommands(() => onPick("commands")),
    {
      ...search,
      id: PICKERS.files,
      title: "Search files",
      keys: "CmdOrCtrl+P",
      run: () => onPick("files"),
    },
    {
      ...search,
      id: PICKERS.symbols,
      title: "Search symbols",
      keys: "CmdOrCtrl+T",
      run: () => onPick("symbols"),
    },
  ];
}

const showCommands = (run: () => void): Command => ({
  id: PICKERS.commands,
  title: "Show all commands",
  keys: "CmdOrCtrl+Shift+P",
  isEnabled: true,
  run,
});

/** Of the code reader, which is one of the views that a tab can hold. */
function readerCommands(state: MainState): Command[] {
  const { reader, installedCopy } = state;
  const isEnabled = reader !== null;
  return [
    {
      id: "source.find",
      title: "Find in file",
      keys: "CmdOrCtrl+F",
      isEnabled: state.onFind !== undefined,
      run: () => state.onFind?.(),
    },
    {
      id: "source.declaration",
      title: "Go to declaration",
      keys: "F12",
      isEnabled,
      run: () => reader?.jump(),
    },
    {
      id: "source.usages",
      title: "Find usages",
      keys: "Shift+F12",
      isEnabled,
      run: () => reader?.findUsages(),
    },
    {
      id: "source.signature",
      title: "Show signature",
      keys: SIGNATURE_KEYS,
      isEnabled,
      run: () => reader?.showSignature(),
    },
    {
      id: "source.installed-copy",
      title: "Open the installed copy",
      keys: null,
      isEnabled: Boolean(installedCopy),
      run: () => installedCopy && state.onGoTo(installedCopy),
    },
  ];
}

function historyCommands(history: MainState["history"]): Command[] {
  return [
    {
      id: "history.back",
      title: "Back",
      keys: "Ctrl+-",
      macKeys: "Ctrl+CmdOrCtrl+Left",
      isEnabled: history.canGoBack,
      run: history.goBack,
    },
    {
      id: "history.forward",
      title: "Forward",
      keys: "Ctrl+Shift+-",
      macKeys: "Ctrl+CmdOrCtrl+Right",
      isEnabled: history.canGoForward,
      run: history.goForward,
    },
  ];
}

export const canBuild = ({ languages }: Repository) =>
  languages.includes("python");

function buildCommands(builds: Builds, repository: Repository): Command[] {
  if (!canBuild(repository)) return [];
  const { build, isBusy, refusal } = builds.stateOf(repository);
  return [
    buildCommand(builds, repository),
    {
      id: `build.show:${repository.id}`,
      title: `Show how the build of ${repository.name} went`,
      keys: null,
      isEnabled: isBusy || Boolean(refusal) || Boolean(build?.end),
      run: () => builds.show(repository),
    },
  ];
}

/** Builds the model of a repository, or cancels the build that runs. */
export function buildCommand(builds: Builds, repository: Repository): Command {
  const { isBusy, isCancelable } = builds.stateOf(repository);
  const { id, name } = repository;
  if (!isBusy) {
    return {
      id: `build.start:${id}`,
      title: `Build the model of ${name}`,
      keys: null,
      isEnabled: true,
      run: () => builds.start(repository),
    };
  }
  return {
    id: `build.cancel:${id}`,
    title: `Cancel the build of ${name}`,
    keys: null,
    isEnabled: isCancelable,
    run: () => builds.cancel(repository),
  };
}

function workspaceCommands(state: MainState): Command[] {
  const { workspaces, shown } = state;
  const command = { keys: null, isEnabled: !state.isBusy };
  const others = workspaces.filter((each) => each !== shown);
  return [
    ...others.map(({ id, name, repositories }) => ({
      ...command,
      id: `workspace.switch:${id}`,
      title: others.some((each) => each.id !== id && each.name === name)
        ? `Switch to workspace ${name} (${folderCount(repositories)})`
        : `Switch to workspace ${name}`,
      run: () => state.onOpen(id),
    })),
    {
      ...command,
      id: "workspace.manage",
      title: "Manage workspaces…",
      run: () => state.onManage(),
    },
  ];
}

function repositoryCommands(
  { isBusy, onManage, onTrust }: MainState,
  repository: Repository,
): Command[] {
  const { id, name, languages, state, trusted } = repository;
  const command = { keys: null, isEnabled: !isBusy };
  return [
    ...(state === "missing"
      ? [
          {
            ...command,
            id: `repository.missing:${id}`,
            title: `Locate ${name} or remove it from the workspace…`,
            run: () => onManage(id),
          },
        ]
      : []),
    ...(languages.includes("rust") && !trusted
      ? [
          {
            ...command,
            id: `repository.trust:${id}`,
            title: `Trust ${name}`,
            run: () => onTrust(repository),
          },
        ]
      : []),
  ];
}

function serverCommands(
  { statuses, restart, pick }: MainState["servers"],
  repositories: Repository[],
): Command[] {
  const command = { keys: null, isEnabled: true };
  return statuses.flatMap(({ repository, language, problem }) => {
    const name = repositories.find(({ id }) => id === repository)?.name;
    if (!problem || !name) return [];
    const server = { repository, language };
    const said = `${LANGUAGE_NAMES[language]} in ${name}`;
    return [
      {
        ...command,
        id: `server.restart:${repository}:${language}`,
        title: `Restart ${said}`,
        run: () => restart(server),
      },
      ...(problem.asksProgram
        ? [
            {
              ...command,
              id: `server.pick:${repository}:${language}`,
              title: `Pick another program for ${said}…`,
              run: () => pick(server),
            },
          ]
        : []),
    ];
  });
}

export interface ManageState {
  /** The one whose details are shown. */
  workspace: Workspace | undefined;
  isRenaming: boolean;
  /** A change of the workspaces is under way, and another one would be dropped. */
  isBusy: boolean;
  onShowCommands(): void;
  onNew(): void;
  onRename(): void;
  onRemove(): void;
  onAddFolder(workspace: string): void;
  onOpen(workspace: string): void;
  onLocate(repository: string): void;
  onRemoveFolder(repository: string): void;
}

export function manageCommands(state: ManageState): Command[] {
  const { workspace, isRenaming, isBusy } = state;
  const showAll = showCommands(state.onShowCommands);
  if (!workspace) return [showAll];
  const { id, name } = workspace;
  const request = { keys: null, isEnabled: !isBusy };
  const heading = { keys: null, isEnabled: !isRenaming };
  return [
    showAll,
    {
      ...request,
      id: "folder.add",
      title: `Add a folder to ${name}…`,
      run: () => state.onAddFolder(id),
    },
    {
      ...request,
      id: "workspace.open",
      title: `Open workspace ${name}`,
      run: () => state.onOpen(id),
    },
    {
      id: "workspace.new",
      title: "New workspace",
      keys: null,
      isEnabled: true,
      run: state.onNew,
    },
    {
      ...heading,
      id: "workspace.rename",
      title: `Rename workspace ${name}`,
      run: state.onRename,
    },
    {
      ...heading,
      id: "workspace.remove",
      title: `Remove workspace ${name}…`,
      run: state.onRemove,
    },
    ...toldApart(workspace.repositories).flatMap((each) =>
      folderCommands(state, each),
    ),
  ];
}

function folderCommands(
  { isBusy, onLocate, onRemoveFolder }: ManageState,
  { id, name, state }: Repository,
): Command[] {
  const command = { keys: null, isEnabled: !isBusy };
  const remove = {
    ...command,
    id: `folder.remove:${id}`,
    title: `Remove ${name} from the workspace`,
    run: () => onRemoveFolder(id),
  };
  if (state === "present") return [remove];
  return [
    {
      ...command,
      id: `folder.locate:${id}`,
      title: `Locate ${name}…`,
      run: () => onLocate(id),
    },
    remove,
  ];
}
