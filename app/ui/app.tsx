import { FileText } from "lucide-react";
import {
  Activity,
  type ComponentProps,
  type ReactNode,
  useRef,
  useState,
} from "react";
import type {
  Host,
  Place,
  Reply,
  Repository,
  Workspace,
} from "../host/contract.ts";
import { ChosenModel, type KnownBuilds, useBuilds } from "./build.tsx";
import { useJumps } from "./jumps.ts";
import { useLinks } from "./links.tsx";
import { useRestoreLostFocusAfter } from "./lost-focus.ts";
import { Actions, NameSearch, useNameSearch } from "./name-search.tsx";
import { useOpenFiles } from "./open-files.ts";
import { ProblemsPanel } from "./problems.tsx";
import { type KnownServers, Servers, useServers } from "./servers.tsx";
import { Sidebar } from "./sidebar.tsx";
import type { SidePanelProps } from "./side-panel.tsx";
import { SidebarToggle } from "./sidebar-toggle.tsx";
import { SourcePage, SourceTabs } from "./source-tabs.tsx";
import type { Spot } from "./state/history.ts";
import { Switcher } from "./switcher.tsx";
import { UsagesPanel, useUsages } from "./usages.tsx";
import { Problems, useWorkspaces } from "./workspaces.tsx";

export function App({ host }: { host: Host }) {
  const { listed, found, open, problems, busy, ask, retry, list } =
    useWorkspaces(host);
  const sidebar = useSidebar();
  useRestoreLostFocusAfter(busy, ...sidebar.besidePage);
  const workspace = found.find(({ id }) => id === open);
  const files = useOpenFiles(host, workspace, list);
  const links = useLinks(host, workspace);
  const servers = useServers(host, workspace, files.tabs.tabs);
  const search = useNameSearch(workspace);
  const builds = useBuilds(host, workspace, files.selected?.repository);
  const manage = () => ask("workspace.manage", {});
  const trust = ({ id, path }: Repository) =>
    ask("workspace.trust", { repository: id, path });

  return (
    <div className="app" aria-busy={busy}>
      <WindowCorner sidebar={workspace && sidebar} />
      <Actions onSearch={search.toggle} builds={builds} />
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
            onMissing={(repository) => ask("workspace.manage", { repository })}
          >
            <Switcher
              workspaces={found}
              shown={workspace}
              busy={busy}
              onOpen={(id) => ask("workspace.switch", { workspace: id })}
              onManage={manage}
            />
          </Sidebar>
        </Activity>
      )}
      <TabRow files={files} workspace={workspace} sidebar={sidebar} />
      <Page
        host={host}
        workspace={workspace}
        files={files}
        servers={servers}
        search={search}
        builds={builds}
        isListed={listed}
        onTrust={trust}
        onManage={manage}
      >
        <Problems problems={problems} onRetry={retry} />
      </Page>
      <Servers
        servers={servers}
        repositories={workspace?.repositories ?? []}
        focusAfterLast={sidebar.besidePage}
      >
        <ChosenModel builds={builds} />
      </Servers>
    </div>
  );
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
        <SidebarToggle
          buttonRef={sidebar.toggleButton}
          shown={sidebar.shown}
          onToggle={sidebar.toggle}
        />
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

/** What is open, and at its side what was asked about it. */
function Page({
  host,
  isListed,
  search,
  builds,
  children,
  ...page
}: Omit<ComponentProps<typeof OpenPage>, "jumps" | "onUsages" | "textRef"> & {
  host: Host;
  servers: KnownServers;
  search: ReturnType<typeof useNameSearch>;
  builds: KnownBuilds;
  onTrust: (repository: Repository) => Promise<Reply<unknown> | undefined>;
  isListed: boolean;
  /** Above what is open. */
  children: ReactNode;
}) {
  const { workspace, files } = page;
  const jumps = useJumps(host, files, workspace);
  const usages = useUsages(host, workspace);
  const source = useRef<HTMLElement>(null);
  const main = useRef<HTMLElement>(null);

  function open(spot: Spot) {
    // The source takes the focus from what is around it.
    main.current?.focus();
    jumps.goTo(spot);
  }

  return (
    <>
      <main ref={main} tabIndex={-1}>
        {children}
        {builds.unlisted && (
          <Problems problems={[builds.unlisted]} onRetry={builds.list} />
        )}
        {builds.models.problems.length > 0 && (
          <Problems
            problems={builds.models.problems}
            onRetry={builds.models.readAgain}
          />
        )}
        {isListed && (
          <OpenPage
            jumps={jumps}
            onUsages={(name, place) => {
              builds.close();
              usages.find(name, place);
            }}
            textRef={source}
            {...page}
          />
        )}
      </main>
      <SidePanels
        workspace={workspace}
        usages={usages}
        builds={builds}
        onOpen={(place) => open({ place })}
        focusAfterwards={[source, main]}
      />
      {search.what && (
        <NameSearch
          key={search.what}
          servers={page.servers}
          what={search.what}
          workspace={workspace}
          onOpen={({ place, symbol }) => {
            search.close();
            open(symbol ? { place } : files.spotOf(place));
          }}
          onTrust={page.onTrust}
          onManage={page.onManage}
          onClose={search.close}
          focusAfterwards={[source, main]}
        />
      )}
    </>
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
    onManage: () => void;
  },
) {
  const { workspace, onManage, ...page } = props;
  const { selected } = page.files;
  if (!workspace) {
    return (
      <EmptyPage title="No workspace is open" onManage={onManage}>
        Open one in Manage Workspaces, or name a new one there.
      </EmptyPage>
    );
  }
  const { repositories } = workspace;
  if (selected) {
    return <SourcePage tab={selected} repositories={repositories} {...page} />;
  }
  if (repositories.length > 0) {
    return (
      <EmptyPage title="No file is open">
        Choose a file in the sidebar to read its source.
      </EmptyPage>
    );
  }
  return (
    <EmptyPage title="No file is open" onManage={onManage}>
      Link a folder in Manage Workspaces to browse its files.
    </EmptyPage>
  );
}

function EmptyPage(props: {
  title: string;
  children: ReactNode;
  onManage?: () => void;
}) {
  return (
    <div className="empty-page">
      <FileText size={32} />
      <h2>{props.title}</h2>
      <p>{props.children}</p>
      {props.onManage && (
        <button type="button" onClick={props.onManage}>
          Manage workspaces…
        </button>
      )}
    </div>
  );
}
