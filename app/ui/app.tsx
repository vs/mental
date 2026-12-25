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
import { useJumps } from "./jumps.ts";
import { useLinks } from "./links.tsx";
import { useRestoreLostFocusAfter } from "./lost-focus.ts";
import { Actions, NameSearch, useNameSearch } from "./name-search.tsx";
import { useOpenFiles } from "./open-files.ts";
import { type KnownServers, Servers, useServers } from "./servers.tsx";
import { Sidebar } from "./sidebar.tsx";
import { SidebarToggle } from "./sidebar-toggle.tsx";
import { SourcePage, SourceTabs } from "./source-tabs.tsx";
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
  const manage = () => ask("workspace.manage", {});
  const trust = ({ id, path }: Repository) =>
    ask("workspace.trust", { repository: id, path });

  return (
    <div className="app" aria-busy={busy}>
      <WindowCorner sidebar={workspace && sidebar} />
      <Actions onSearch={search.toggle} />
      {workspace && (
        <Activity mode={sidebar.shown ? "visible" : "hidden"}>
          <Sidebar
            ref={sidebar.whole}
            shown={workspace}
            repositoriesRef={sidebar.repositories}
            files={files}
            links={links}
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
      <TabRow
        files={files}
        repositories={workspace?.repositories}
        focusAfterLast={sidebar.besidePage}
      />
      <Page
        host={host}
        workspace={workspace}
        files={files}
        servers={servers}
        search={search}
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
      />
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
function TabRow({
  repositories,
  ...row
}: Omit<ComponentProps<typeof SourceTabs>, "repositories"> & {
  /** None if no workspace is open. */
  repositories: Repository[] | undefined;
}) {
  const hasTabs = row.files.tabs.tabs.length > 0;
  return (
    <section className="top-row" aria-label={hasTabs ? "Tabs" : undefined}>
      {repositories && <SourceTabs repositories={repositories} {...row} />}
    </section>
  );
}

/** What is open, and at its side what was asked about it. */
function Page({
  host,
  isListed,
  search,
  children,
  ...page
}: Omit<ComponentProps<typeof OpenPage>, "jumps" | "onUsages" | "textRef"> & {
  host: Host;
  servers: KnownServers;
  search: ReturnType<typeof useNameSearch>;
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
  const { asked } = usages;

  function open(place: Place) {
    // The source takes the focus from what is around it.
    main.current?.focus();
    jumps.goTo({
      place,
      matchedByName: false,
      installedCopy: null,
      problem: null,
    });
  }

  return (
    <>
      <main ref={main} tabIndex={-1}>
        {children}
        {isListed && (
          <OpenPage
            jumps={jumps}
            onUsages={usages.find}
            textRef={source}
            {...page}
          />
        )}
      </main>
      {workspace && asked && (
        <UsagesPanel
          key={asked.search}
          asked={asked}
          heard={usages.heard}
          repositories={workspace.repositories}
          onOpen={open}
          onAgain={usages.again}
          onClose={usages.close}
          focusAfterwards={[source, main]}
        />
      )}
      {search.what && (
        <NameSearch
          key={search.what}
          servers={page.servers}
          what={search.what}
          workspace={workspace}
          onOpen={({ place, symbol }) => {
            search.close();
            open(symbol ? place : files.spotOf(place).place);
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
