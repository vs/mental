import { FileText } from "lucide-react";
import {
  Activity,
  type ComponentProps,
  type ReactNode,
  type RefObject,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import type { Host, Place, Repository, Workspace } from "../host/contract.ts";
import { ChosenModel, type KnownBuilds, useBuilds } from "./build.tsx";
import { TextCommandButton, WindowCommands } from "./command-button.tsx";
import { mainCommands, type Reader } from "./commands.ts";
import { type Jumps, useJumps } from "./jumps.ts";
import { useLastInput } from "./last-input.ts";
import { useLinks } from "./links.tsx";
import { restoreLostFocus, useRestoreLostFocusAfter } from "./lost-focus.ts";
import { Actions, NameSearch, usePicked } from "./name-search.tsx";
import { type OpenFiles, useOpenFiles } from "./open-files.ts";
import { Palette } from "./palette.tsx";
import { Problem } from "./problem.tsx";
import { ProblemsPanel } from "./problems.tsx";
import { Servers, useServers } from "./servers.tsx";
import { Sidebar } from "./sidebar.tsx";
import type { SidePanelProps } from "./side-panel.tsx";
import { SidebarToggle } from "./sidebar-toggle.tsx";
import { SourcePage, SourceTabs } from "./source-tabs.tsx";
import type { Spot } from "./state/history.ts";
import { toldApart } from "./state/tabs.ts";
import { Switcher } from "./switcher.tsx";
import { useCommands } from "./use-commands.ts";
import { UsagesPanel, useUsages } from "./usages.tsx";
import { Problems, useWorkspaces } from "./workspaces.tsx";

export function App({ host }: { host: Host }) {
  const app = useApp(host);
  const { workspace, files, links, builds, sidebar, busy, trust } = app;
  useRestoreLostFocusAfter(busy, ...sidebar.besidePage);
  useCommands(host, "main", app.commands);
  useLastInput();

  return (
    <WindowCommands value={app.commands}>
      <div className="app" aria-busy={busy}>
        <WindowCorner sidebar={workspace && sidebar} />
        <Actions builds={builds} />
        {workspace && (
          <Activity mode={sidebar.shown ? "visible" : "hidden"}>
            <Sidebar
              ref={sidebar.whole}
              shown={workspace}
              repositoriesRef={sidebar.repositories}
              files={files}
              links={links}
              builds={builds}
              onTrust={trust}
              onAddLibrary={(asked) => app.ask("workspace.addLibrary", asked)}
            >
              <Switcher workspaces={app.found} shown={workspace} />
            </Sidebar>
          </Activity>
        )}
        <TabRow files={files} workspace={workspace} sidebar={sidebar} />
        <Page {...app} />
        <Servers
          servers={app.servers}
          repositories={workspace?.repositories ?? []}
          focusAfterLast={sidebar.besidePage}
        >
          <ChosenModel builds={builds} />
        </Servers>
      </div>
    </WindowCommands>
  );
}

/** All that the main window holds, and what can be done with it. */
function useApp(host: Host) {
  const known = useToldApart(useWorkspaces(host));
  const { found, open, ask, list } = known;
  const sidebar = useSidebar();
  const workspace = found.find(({ id }) => id === open);
  const files = useOpenFiles(host, workspace, list);
  const { selected } = files;
  const links = useLinks(host, workspace);
  const servers = useServers(host, workspace, files.tabs.tabs);
  const picked = usePicked(workspace);
  const builds = useBuilds(host, workspace, selected?.repository);
  const usages = inPlaceOf(builds, useUsages(host, workspace));
  const jumps = useJumps(host, files, workspace, usages.find);
  const [reader, setReader] = useState<Reader | null>(null);
  const page = usePageParts();
  const trust = ({ id, path }: Repository) =>
    ask("workspace.trust", { repository: id, path });

  const commands = mainCommands({
    workspaces: found,
    shown: workspace,
    isBusy: known.busy,
    onOpen: (id) => ask("workspace.switch", { workspace: id }),
    onManage: (repository) =>
      ask("workspace.manage", repository === undefined ? {} : { repository }),
    onTrust: trust,
    onPick: picked.toggle,
    onToggleSidebar: sidebar.toggle,
    onCloseTab: closingOf(files, page, sidebar),
    history: historyOf(files, jumps, page),
    reader,
    installedCopy: selected && files.spotOf(selected).installedCopy,
    onGoTo: (place) => jumps.goTo({ place }),
    builds,
    servers,
  });

  return {
    ...known,
    commands,
    workspace,
    sidebar,
    files,
    links,
    servers,
    picked,
    builds,
    jumps,
    usages,
    setReader,
    page,
    trust,
  };
}

/** There is room for one of them at the side of the page. */
const inPlaceOf = (
  builds: KnownBuilds,
  usages: ReturnType<typeof useUsages>,
) => ({
  ...usages,
  find(name: string, place: Place): void {
    builds.close();
    usages.find(name, place);
  },
});

type PageParts = ReturnType<typeof usePageParts>;

/** What takes the focus in the page: the open file's text, or all of it. */
function usePageParts() {
  return {
    source: useRef<HTMLElement>(null),
    main: useRef<HTMLElement>(null),
  };
}

/** Whatever names a repository here then says which one it is. */
function useToldApart<T extends { found: Workspace[] }>(known: T): T {
  const found = useMemo(
    () =>
      known.found.map((workspace) => ({
        ...workspace,
        repositories: toldApart(workspace.repositories),
      })),
    [known.found],
  );
  return { ...known, found };
}

function historyOf(
  { canGoBack, canGoForward, goBack, goForward, selected }: OpenFiles,
  jumps: Jumps,
  { main }: PageParts,
) {
  /** With no tab open, the source takes the focus from what is around it. */
  const visiting = (visit: () => void) => () => {
    if (!selected) main.current?.focus();
    jumps.forget();
    visit();
  };
  return {
    canGoBack,
    canGoForward,
    goBack: visiting(goBack),
    goForward: visiting(goForward),
  };
}

/** Closes the open tab, if any. The focus moves only if the tab had it. */
function closingOf(
  { tabs, selected, close }: OpenFiles,
  { source, main }: PageParts,
  { besidePage }: ReturnType<typeof useSidebar>,
) {
  if (!selected) return undefined;
  return () => {
    flushSync(() => close(selected));
    const isLast = tabs.tabs.length === 1;
    restoreLostFocus(...(isLast ? besidePage : [source, main]));
  };
}

function useSidebar() {
  const [shown, setShown] = useState(true);
  const whole = useRef<HTMLElement>(null);
  const repositories = useRef<HTMLUListElement>(null);
  const toggleButton = useRef<HTMLButtonElement>(null);

  function toggle() {
    if (whole.current?.contains(document.activeElement)) {
      (toggleButton.current as HTMLButtonElement).focus();
    }
    setShown(!shown);
  }

  return {
    shown,
    whole,
    repositories,
    toggleButton,
    /** What takes the focus when what had it is gone. */
    besidePage: [repositories, toggleButton],
    toggle,
  };
}

/** Where the window's own buttons are, in place of a title bar. */
function WindowCorner(props: {
  sidebar: ReturnType<typeof useSidebar> | undefined;
}) {
  const { sidebar } = props;
  return (
    <header className="top-row window-corner">
      {sidebar && (
        <SidebarToggle buttonRef={sidebar.toggleButton} shown={sidebar.shown} />
      )}
    </header>
  );
}

/** A region with a name is a landmark, which an empty one shouldn't be. */
function TabRow(props: {
  files: ReturnType<typeof useOpenFiles>;
  workspace: Workspace | undefined;
  sidebar: ReturnType<typeof useSidebar>;
}) {
  const { files, workspace, sidebar } = props;
  const hasTabs = files.tabs.tabs.length > 0;
  return (
    <section className="top-row" aria-label={hasTabs ? "Tabs" : undefined}>
      {workspace && (
        <SourceTabs
          files={files}
          repositories={workspace.repositories}
          focusAfterLast={sidebar.besidePage}
        />
      )}
    </section>
  );
}

type MainWindow = ReturnType<typeof useApp>;

/** What is open, and at its side what was asked about it. */
function Page(app: MainWindow) {
  const { workspace, files, servers, builds, jumps } = app;
  const { main, source } = app.page;
  const focusAfterwards = [source, main];
  const { viewState } = files;

  function closeNotice() {
    flushSync(viewState.closeNotice);
    restoreLostFocus(...focusAfterwards);
  }

  function open(spot: Spot) {
    // The source takes the focus from what is around it.
    main.current?.focus();
    jumps.goTo(spot);
  }

  return (
    <>
      <main
        ref={main}
        tabIndex={-1}
        aria-busy={workspace && !viewState.isRestored}
      >
        <Problems problems={app.problems} onRetry={app.retry} />
        {builds.unlisted && (
          <Problems problems={[builds.unlisted]} onRetry={builds.list} />
        )}
        {builds.models.problems.length > 0 && (
          <Problems
            problems={builds.models.problems}
            onRetry={builds.models.readAgain}
          />
        )}
        {viewState.notice && (
          <Problem
            message={viewState.notice}
            buttons={[{ label: "Close", onClick: closeNotice }]}
          />
        )}
        {app.listed && (
          <OpenPage
            workspace={workspace}
            files={files}
            servers={servers}
            jumps={jumps}
            onUsages={app.usages.find}
            onTrust={app.trust}
            textRef={source}
            readerRef={app.setReader}
          />
        )}
      </main>
      <SidePanels
        workspace={workspace}
        usages={app.usages}
        builds={builds}
        onOpen={(place) => open({ place })}
        focusAfterwards={focusAfterwards}
      />
      <Pickers app={app} onOpen={open} focusAfterwards={focusAfterwards} />
    </>
  );
}

/** The one that is open. */
function Pickers(props: {
  app: MainWindow;
  onOpen: (spot: Spot) => void;
  focusAfterwards: RefObject<HTMLElement | null>[];
}) {
  const { app, onOpen, focusAfterwards } = props;
  const { what, close } = app.picked;
  if (!what) return null;
  if (what === "commands") {
    return (
      <Palette
        commands={app.commands}
        onClose={close}
        focusAfterwards={focusAfterwards}
      />
    );
  }
  return (
    <NameSearch
      key={what}
      servers={app.servers}
      what={what}
      workspace={app.workspace}
      onOpen={({ place, symbol }) => {
        close();
        onOpen(symbol ? { place } : app.files.spotOf(place));
      }}
      onTrust={app.trust}
      onClose={close}
      focusAfterwards={focusAfterwards}
    />
  );
}

/** The usages, or a build that was asked for after them. */
function SidePanels(
  props: Omit<SidePanelProps, "onClose"> & {
    workspace: Workspace | undefined;
    usages: ReturnType<typeof useUsages>;
    builds: KnownBuilds;
    onOpen: (place: Place) => void;
  },
) {
  const { workspace, usages, builds, ...panel } = props;
  const { asked } = usages;
  const { shown } = builds;
  return (
    <>
      {workspace && asked && (
        <Activity mode={shown ? "hidden" : "visible"}>
          <UsagesPanel
            key={asked.search}
            asked={asked}
            heard={usages.heard}
            repositories={workspace.repositories}
            onAgain={() => usages.again(asked)}
            onClose={usages.close}
            {...panel}
          />
        </Activity>
      )}
      {shown && (
        <ProblemsPanel
          key={shown.opening}
          repository={shown.repository}
          takesFocus={shown.takesFocus}
          state={builds.stateOf(shown.repository)}
          onClose={builds.close}
          {...panel}
        />
      )}
    </>
  );
}

function OpenPage(
  props: Omit<ComponentProps<typeof SourcePage>, "tab" | "repositories"> & {
    workspace: Workspace | undefined;
  },
) {
  const { workspace, ...page } = props;
  const { selected } = page.files;
  if (!workspace) {
    return (
      <EmptyPage
        title="No workspace is open"
        button={<TextCommandButton id="workspace.manage" />}
      >
        Open one in Manage Workspaces, or name a new one there.
      </EmptyPage>
    );
  }
  const { repositories } = workspace;
  if (selected) {
    return <SourcePage tab={selected} repositories={repositories} {...page} />;
  }
  // What was open may still come.
  if (!page.files.viewState.isRestored) return null;
  if (repositories.length > 0) {
    return (
      <EmptyPage title="No file is open">
        Choose a file in the sidebar to read its source.
      </EmptyPage>
    );
  }
  return (
    <EmptyPage
      title="No file is open"
      button={<TextCommandButton id="workspace.manage" />}
    >
      Add a folder in Manage Workspaces to browse its files.
    </EmptyPage>
  );
}

function EmptyPage(props: {
  title: string;
  children: ReactNode;
  button?: ReactNode;
}) {
  return (
    <div className="empty-page">
      <FileText size={32} />
      <h2>{props.title}</h2>
      <p>{props.children}</p>
      {props.button}
    </div>
  );
}
