import {
  RiAddLine,
  RiFolder3Line,
  RiFolderWarningLine,
} from "@remixicon/react";
import type { Ref } from "react";
import type { Repository, Workspace } from "../host/contract.ts";

interface RepositoryActions {
  onLocate: (repository: string) => void;
  onUnlink: (repository: string) => void;
}

interface SidebarProps extends RepositoryActions {
  workspaces: Workspace[];
  /** The one shown, out of `workspaces`. */
  workspace: Workspace;
  onChoose: (workspace: string) => void;
  onNew: () => void;
  /** The list of repositories, which can take the focus. */
  listRef: Ref<HTMLUListElement>;
}

export function Sidebar(props: SidebarProps) {
  const { workspaces, workspace, onChoose, onNew, listRef, ...actions } = props;
  return (
    <nav className="sidebar">
      <div className="workspace-choice">
        <select
          aria-label="Workspace"
          value={workspace.id}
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
      <ul aria-label="Repositories" ref={listRef} tabIndex={-1}>
        {workspace.repositories.map((repository) => (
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
  const { id, name, path, state } = props.repository;
  const missing = state === "missing";
  const Icon = missing ? RiFolderWarningLine : RiFolder3Line;
  return (
    <li title={path} className={state}>
      <Icon size={16} aria-hidden />
      <span className="repository-name">{name}</span>
      {missing && (
        <button
          type="button"
          aria-label={`Locate ${name}`}
          onClick={() => props.onLocate(id)}
        >
          Locate
        </button>
      )}
      <button
        type="button"
        aria-label={`Unlink ${name}`}
        onClick={() => props.onUnlink(id)}
      >
        Unlink
      </button>
      {missing && (
        <span className="missing-path">
          Missing <code>{path}</code>
        </span>
      )}
    </li>
  );
}
