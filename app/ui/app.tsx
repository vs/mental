import { FileText } from "lucide-react";
import { Activity, type ReactNode, useRef, useState } from "react";
import type { Host, Repository } from "../host/contract.ts";
import { useLinks } from "./links.tsx";
import { useRestoreLostFocusAfter } from "./lost-focus.ts";
import { type OpenFiles, useOpenFiles } from "./open-files.ts";
import { Sidebar } from "./sidebar.tsx";
import { Servers, useServers } from "./servers.tsx";
import { SidebarToggle } from "./sidebar-toggle.tsx";
import { SourcePage, SourceTabs } from "./source-tabs.tsx";
import { Switcher } from "./switcher.tsx";
import { Problems, useWorkspaces } from "./workspaces.tsx";

export function App({ host }: { host: Host }) {
  const { listed, found, open, problems, busy, ask, retry, list } =
    useWorkspaces(host);
  const sidebar = useSidebar();
  const repositories = useRef<HTMLUListElement>(null);
  const besidePage = [repositories, sidebar.toggleButton];
  useRestoreLostFocusAfter(busy, ...besidePage);
  const workspace = found.find(({ id }) => id === open);
  const files = useOpenFiles(host, workspace, list);
  const links = useLinks(host, workspace);
  const servers = useServers(host, workspace, files.tabs.tabs);
  const manage = () => ask("workspace.manage", {});

  return (
    <div className="app" aria-busy={busy}>
      <WindowCorner sidebar={workspace && sidebar} />
      {workspace && (
        <Activity mode={sidebar.shown ? "visible" : "hidden"}>
          <Sidebar
            ref={sidebar.whole}
            shown={workspace}
            repositoriesRef={repositories}
            files={files}
            links={links}
            onTrust={({ id, path }) =>
              ask("workspace.trust", { repository: id, path })
            }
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
      <TabRow hasTabs={files.tabs.tabs.length > 0}>
        {workspace && (
          <SourceTabs
            files={files}
            repositories={workspace.repositories}
            focusAfterLast={besidePage}
          />
        )}
      </TabRow>
      <main>
        <Problems problems={problems} onRetry={retry} />
        {workspace && (
          <OpenPage
            files={files}
            repositories={workspace.repositories}
            onManage={manage}
          />
        )}
        {listed && !workspace && (
          <EmptyPage title="No workspace is open" onManage={manage}>
            Open one in Manage Workspaces, or name a new one there.
          </EmptyPage>
        )}
      </main>
      <Servers
        servers={servers}
        repositories={workspace?.repositories ?? []}
        focusAfterLast={besidePage}
      />
    </div>
  );
}

function useSidebar() {
  const [shown, setShown] = useState(true);
  const whole = useRef<HTMLElement>(null);
  const toggleButton = useRef<HTMLButtonElement>(null);

  function toggle() {
    if (whole.current?.contains(document.activeElement)) {
      (toggleButton.current as HTMLButtonElement).focus();
    }
    setShown(!shown);
  }

  return { shown, whole, toggleButton, toggle };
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
function TabRow(props: { hasTabs: boolean; children: ReactNode }) {
  return (
    <section
      className="top-row"
      aria-label={props.hasTabs ? "Tabs" : undefined}
    >
      {props.children}
    </section>
  );
}

function OpenPage(props: {
  files: OpenFiles;
  repositories: Repository[];
  onManage: () => void;
}) {
  const { files, repositories, onManage } = props;
  const { tabs, selected } = files.tabs;
  const shown = tabs.find(({ id }) => id === selected);
  if (shown) {
    return (
      <SourcePage
        key={shown.id}
        tab={shown}
        files={files}
        repositories={repositories}
      />
    );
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
