import {
  RiAddLine,
  RiFolderAddLine,
  RiFolder3Line,
  RiFolderOpenLine,
  RiFolderWarningLine,
} from "@remixicon/react";
import { type Ref, useRef } from "react";
import type { Repository, Workspace } from "../host/contract.ts";
import { RepositoryLibraries } from "./libraries.tsx";
import { useRestoreLostFocusAfter } from "./lost-focus.ts";
import type { OpenFiles } from "./open-files.ts";
import { FileTree } from "./tree.tsx";

interface RepositoryActions {
  files: OpenFiles;
  onLocate: (repository: string) => void;
  onUnlink: (repository: string) => void;
}

interface SidebarProps extends RepositoryActions {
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
  const { naming, onLink, ...actions } = rest;
  return (
    <nav className="sidebar">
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
        <button type="button" aria-label="New workspace" onClick={onNew}>
          <RiAddLine size={16} aria-hidden />
        </button>
      </div>
      {!naming && (
        <button type="button" className="primary" onClick={onLink}>
          <RiFolderAddLine size={16} aria-hidden />
          Link a folder
        </button>
      )}
      <ul aria-label="Repositories" ref={repositoriesRef} tabIndex={-1}>
        {shown.repositories.map((repository) => (
          <RepositoryRow
            key={repository.id}
            repository={repository}
            {...actions}
          />
        ))}
      </ul>
    </nav>
  );
}

function RepositoryRow(props: RepositoryActions & { repository: Repository }) {
  const { files } = props;
  const { id, name, path, state, languages } = props.repository;
  const open = files.listings.openFolders(id).has("");
  const hasLibraries =
    open && state === "present" && languages.includes("python");
  const toggle = useRef<HTMLButtonElement>(null);
  const unlisted = files.listings.answers.get(id)?.error !== undefined;
  useRestoreLostFocusAfter(unlisted, toggle);
  return (
    <li className={state}>
      <div className="repository" title={path}>
        {state === "missing" ? (
          <>
            <RiFolderWarningLine size={16} aria-hidden />
            <span className="repository-name">{name}</span>
            <button
              type="button"
              aria-label={`Locate ${name}`}
              onClick={() => props.onLocate(id)}
            >
              Locate
            </button>
          </>
        ) : (
          <RepositoryToggle
            buttonRef={toggle}
            name={name}
            open={open}
            onToggle={() => files.toggleRepository(id)}
          />
        )}
        <button
          type="button"
          aria-label={`Unlink ${name}`}
          onClick={() => props.onUnlink(id)}
        >
          Unlink
        </button>
      </div>
      {state === "missing" ? (
        <span className="missing-path">
          Missing <code>{path}</code>
        </span>
      ) : (
        <RepositoryFiles {...props} />
      )}
      {hasLibraries && (
        <RepositoryLibraries files={files} repository={props.repository} />
      )}
    </li>
  );
}

function RepositoryToggle(props: {
  buttonRef: Ref<HTMLButtonElement>;
  name: string;
  open: boolean;
  onToggle: () => void;
}) {
  const Icon = props.open ? RiFolderOpenLine : RiFolder3Line;
  return (
    <button
      ref={props.buttonRef}
      type="button"
      className="repository-toggle"
      aria-expanded={props.open}
      onClick={props.onToggle}
    >
      <Icon size={16} aria-hidden />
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
        <div role="alert" className="unlisted">
          <p>{listing.error.message}</p>
          <button type="button" onClick={() => files.refresh(id)}>
            List {name} again
          </button>
        </div>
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
