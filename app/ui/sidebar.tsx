import { ChevronRight, TriangleExclamationPoint } from "lucide-react";
import { type ReactNode, type Ref, useRef } from "react";
import type { Repository, Workspace } from "../host/contract.ts";
import { type KnownBuilds, RepositoryBuild } from "./build.tsx";
import { CommandButton } from "./command-button.tsx";
import { RepositoryLibraries } from "./libraries.tsx";
import {
  LinksProblem,
  RepositoryLinks,
  type WorkspaceLinks,
} from "./links.tsx";
import { useRestoreLostFocusAfter } from "./lost-focus.ts";
import type { OpenFiles } from "./open-files.ts";
import type { AddLibrary } from "./outside-libraries.tsx";
import { Problem } from "./problem.tsx";
import { type SidebarState, useSidebarPlace } from "./sidebar-state.ts";
import { FileTree } from "./tree.tsx";

interface RepositoryActions {
  files: OpenFiles;
  links: WorkspaceLinks;
  builds: KnownBuilds;
  onTrust: (repository: Repository) => void;
  onAddLibrary: AddLibrary;
}

interface SidebarProps extends RepositoryActions {
  sidebar: SidebarState;
  shown: Workspace;
  /** What stands below the repositories. */
  children: ReactNode;
}

export function Sidebar(props: SidebarProps) {
  const { sidebar, shown, children, ...actions } = props;
  const { files, links } = actions;
  const { whole, repositories } = sidebar;
  const trees = useRef<HTMLDivElement>(null);
  const areLinked = links.answer !== undefined;
  const lists = { ...files.restoredLists, areLinked };
  useSidebarPlace(trees, sidebar, lists, files.viewState.changed);
  useRestoreLostFocusAfter(links.answer?.error !== undefined, repositories);

  function toggle(id: string): void {
    if (!files.listings.isOpen(id)) links.find();
    files.toggleRepository(id);
  }

  function leadTo({ id, state }: Repository): void {
    if (state === "present" && !files.listings.isOpen(id)) toggle(id);
    const control = `[data-repository="${id}"] button`;
    (document.querySelector(control) as HTMLElement).focus();
  }

  return (
    <nav ref={whole} className="sidebar">
      <div ref={trees} className="sidebar-trees scrolls-rows">
        <LinksProblem links={links} />
        <ul aria-label="Repositories" ref={repositories} tabIndex={-1}>
          {shown.repositories.map((repository) => (
            <RepositoryRow
              key={repository.id}
              repository={repository}
              repositories={shown.repositories}
              onToggle={toggle}
              onLead={leadTo}
              {...actions}
            />
          ))}
        </ul>
      </div>
      <div className="sidebar-foot">{children}</div>
    </nav>
  );
}

interface RepositoryRowProps extends RepositoryActions {
  repository: Repository;
  repositories: Repository[];
  onToggle: (id: string) => void;
  onLead: (to: Repository) => void;
}

function RepositoryRow(props: RepositoryRowProps) {
  const { files } = props;
  const { id, name, path, state, languages } = props.repository;
  const open = files.listings.openFolders(id).has("");
  const hasLibraries = open && state === "present" && languages.length > 0;
  const control = useRef<HTMLButtonElement>(null);
  const unlisted = files.listings.answers.get(id)?.error !== undefined;
  useRestoreLostFocusAfter(unlisted, control);
  useRestoreLostFocusAfter(state === "present", control);
  useRestoreLostFocusAfter(state === "missing", control);
  return (
    <li className={state} data-repository={id}>
      <div className="repository" title={path}>
        {state === "missing" ? (
          <>
            <RepositoryName {...props.repository} />
            <CommandButton
              ref={control}
              id={`repository.missing:${id}`}
              label={`${name} is missing: locate it or remove it from the workspace`}
            >
              <TriangleExclamationPoint size={15} className="warning" />
            </CommandButton>
          </>
        ) : (
          <RepositoryToggle
            buttonRef={control}
            repository={props.repository}
            open={open}
            onToggle={() => props.onToggle(id)}
          />
        )}
        <RepositoryBuild repository={props.repository} builds={props.builds} />
      </div>
      {state === "present" && <RepositoryFiles {...props} />}
      {state === "present" && (
        <RepositoryLinks {...props} open={open} focusAfterwards={control} />
      )}
      {hasLibraries && <RepositoryLibraries {...props} />}
    </li>
  );
}

function RepositoryToggle(props: {
  buttonRef: Ref<HTMLButtonElement>;
  repository: Repository;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      ref={props.buttonRef}
      type="button"
      className="repository-toggle"
      aria-expanded={props.open}
      onClick={props.onToggle}
    >
      <ChevronRight size={16} className="chevron" />
      <RepositoryName {...props.repository} />
    </button>
  );
}

const RepositoryName = ({ name }: Repository) => (
  <span className="repository-name">{name}</span>
);

function RepositoryFiles(props: RepositoryRowProps) {
  const { files, links, repository } = props;
  const { id, name } = repository;
  const listing = files.listings.answers.get(id);
  const open = files.listings.openFolders(id);
  const shown = files.tabs.tabs.find(({ id }) => id === files.tabs.selected);
  const paths = open.has("") ? listing?.value : undefined;

  return (
    <>
      {listing?.error && (
        <Problem
          message={listing.error.message}
          buttons={[
            {
              label: `List ${name} again`,
              onClick: () => {
                files.refresh(id);
                links.find();
              },
            },
          ]}
        />
      )}
      {open.has("") && !listing && <p className="no-files">Listing files</p>}
      {paths?.length === 0 && <p className="no-files">No files</p>}
      {paths && paths.length > 0 && (
        <FileTree
          label={`Files of ${name}`}
          paths={paths}
          open={open}
          selected={shown?.repository === id ? shown.path : undefined}
          onToggle={(folder) => files.listings.toggleFolder(id, folder)}
          onOpen={(path, lasting) => {
            const open = lasting ? files.openLasting : files.openTemporary;
            open({ repository: id, path });
          }}
        />
      )}
    </>
  );
}
