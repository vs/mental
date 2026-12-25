import { ChevronRight, TriangleExclamationPoint } from "lucide-react";
import { type ReactNode, type Ref, type RefObject, useRef } from "react";
import type { Repository, Workspace } from "../host/contract.ts";
import { type KnownBuilds, RepositoryBuild } from "./build.tsx";
import { IconButton } from "./icon-button.tsx";
import { RepositoryLibraries } from "./libraries.tsx";
import {
  LinksProblem,
  RepositoryLinks,
  type WorkspaceLinks,
} from "./links.tsx";
import { useRestoreLostFocusAfter } from "./lost-focus.ts";
import type { OpenFiles } from "./open-files.ts";
import { Problem } from "./problem.tsx";
import { FileTree } from "./tree.tsx";

interface RepositoryActions {
  files: OpenFiles;
  links: WorkspaceLinks;
  builds: KnownBuilds;
  onTrust: (repository: Repository) => void;
  onMissing: (repository: string) => void;
}

interface SidebarProps extends RepositoryActions {
  ref: Ref<HTMLElement>;
  shown: Workspace;
  repositoriesRef: RefObject<HTMLUListElement | null>;
  /** What stands below the repositories. */
  children: ReactNode;
}

export function Sidebar(props: SidebarProps) {
  const { ref, shown, repositoriesRef, children, ...actions } = props;
  const { links } = actions;
  useRestoreLostFocusAfter(links.answer?.error !== undefined, repositoriesRef);
  return (
    <nav ref={ref} className="sidebar">
      <div className="sidebar-trees scrolls-rows">
        <LinksProblem links={links} />
        <ul aria-label="Repositories" ref={repositoriesRef} tabIndex={-1}>
          {shown.repositories.map((repository) => (
            <RepositoryRow
              key={repository.id}
              repository={repository}
              repositories={shown.repositories}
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
}

function RepositoryRow(props: RepositoryRowProps) {
  const { files, links } = props;
  const { id, name, path, state, languages } = props.repository;
  const open = files.listings.openFolders(id).has("");
  const hasLibraries = open && state === "present" && languages.length > 0;
  const toggle = useRef<HTMLButtonElement>(null);
  const unlisted = files.listings.answers.get(id)?.error !== undefined;
  useRestoreLostFocusAfter(unlisted, toggle);
  return (
    <li className={state}>
      <div className="repository" title={path}>
        {state === "missing" ? (
          <>
            <span className="repository-name">{name}</span>
            <IconButton
              label={`${name} is missing: locate or unlink it`}
              onClick={() => props.onMissing(id)}
            >
              <TriangleExclamationPoint size={15} className="warning" />
            </IconButton>
          </>
        ) : (
          <RepositoryToggle
            buttonRef={toggle}
            name={name}
            open={open}
            onToggle={() => {
              if (!open) links.find();
              files.toggleRepository(id);
            }}
          />
        )}
        <RepositoryBuild repository={props.repository} builds={props.builds} />
      </div>
      {state === "present" && <RepositoryFiles {...props} />}
      {state === "present" && <RepositoryLinks {...props} open={open} />}
      {hasLibraries && <RepositoryLibraries {...props} />}
    </li>
  );
}

function RepositoryToggle(props: {
  buttonRef: Ref<HTMLButtonElement>;
  name: string;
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
      <span className="repository-name">{props.name}</span>
    </button>
  );
}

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
