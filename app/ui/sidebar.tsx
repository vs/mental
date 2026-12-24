import {
  ChevronRight,
  ChevronsUpDown,
  FolderPlus,
  FolderSearch,
  LinkBroken,
  Plus,
  TriangleExclamationPoint,
} from "lucide-react";
import { type ReactNode, type Ref, useRef } from "react";
import type { Repository, Workspace } from "../host/contract.ts";
import { RepositoryLibraries } from "./libraries.tsx";
import { useRestoreLostFocusAfter } from "./lost-focus.ts";
import type { OpenFiles } from "./open-files.ts";
import { Problem } from "./problem.tsx";
import { FileTree } from "./tree.tsx";

interface RepositoryActions {
  files: OpenFiles;
  onLocate: (repository: string) => void;
  onUnlink: (repository: string) => void;
  onTrust: (repository: string) => void;
}

interface SidebarProps extends RepositoryActions {
  ref: Ref<HTMLElement>;
  workspaces: Workspace[];
  shown: Workspace;
  onChoose: (workspace: string) => void;
  onNew: () => void;
  naming: boolean;
  onLink: () => void;
  repositoriesRef: Ref<HTMLUListElement>;
}

export function Sidebar(props: SidebarProps) {
  const { workspaces, shown, onChoose, onNew, repositoriesRef, ...rest } =
    props;
  const { ref, naming, onLink, ...actions } = rest;
  return (
    <nav ref={ref} className="sidebar">
      <div className="sidebar-trees">
        <ul aria-label="Repositories" ref={repositoriesRef} tabIndex={-1}>
          {shown.repositories.map((repository) => (
            <RepositoryRow
              key={repository.id}
              repository={repository}
              {...actions}
            />
          ))}
        </ul>
      </div>
      <div className="sidebar-foot">
        <div className="workspace-choice">
          <select
            aria-label="Workspace"
            value={shown.id}
            onChange={(event) => onChoose(event.target.value)}
          >
            {workspaces.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
          <ChevronsUpDown size={15} />
        </div>
        {!naming && (
          <IconButton label="Link a folder" onClick={onLink}>
            <FolderPlus size={18} />
          </IconButton>
        )}
        <IconButton label="New workspace" onClick={onNew}>
          <Plus size={18} />
        </IconButton>
      </div>
    </nav>
  );
}

function IconButton(props: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="icon-button"
      aria-label={props.label}
      title={props.label}
      onClick={props.onClick}
    >
      {props.children}
    </button>
  );
}

function RepositoryRow(props: RepositoryActions & { repository: Repository }) {
  const { files } = props;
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
            <TriangleExclamationPoint size={15} className="warning" />
            <IconButton
              label={`Locate ${name}`}
              onClick={() => props.onLocate(id)}
            >
              <FolderSearch size={16} />
            </IconButton>
          </>
        ) : (
          <RepositoryToggle
            buttonRef={toggle}
            name={name}
            open={open}
            onToggle={() => files.toggleRepository(id)}
          />
        )}
        <IconButton label={`Unlink ${name}`} onClick={() => props.onUnlink(id)}>
          <LinkBroken size={16} />
        </IconButton>
      </div>
      {state === "missing" ? (
        <span className="missing-path">
          Missing <code>{path}</code>
        </span>
      ) : (
        <RepositoryFiles {...props} />
      )}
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

function RepositoryFiles(props: { files: OpenFiles; repository: Repository }) {
  const { files, repository } = props;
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
          button={{
            label: `List ${name} again`,
            onClick: () => files.refresh(id),
          }}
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
