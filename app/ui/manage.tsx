import {
  FolderGit2,
  FolderPlus,
  LinkBroken,
  Pencil,
  Plus,
  Trash,
  TriangleExclamationPoint,
} from "lucide-react";
import {
  type RefObject,
  type SubmitEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { Host, Repository, Workspace } from "../host/contract.ts";
import { IconButton } from "./icon-button.tsx";
import { restoreLostFocus, useRestoreLostFocusAfter } from "./lost-focus.ts";
import { folderCount, Problems, useWorkspaces } from "./workspaces.tsx";

type Ask = ReturnType<typeof useWorkspaces>["ask"];

/** Names workspaces, and links folders into them. */
export function ManageWorkspaces({ host }: { host: Host }) {
  const { listed, found, open, problems, busy, ask, retry } =
    useWorkspaces(host);
  const [chosen, setChosen] = useState<string>();
  const [naming, setNaming] = useState(false);
  const { folder, forgetFolder } = useFolderInAddress();

  const holder = found.find(({ repositories }) =>
    repositories.some(({ id }) => id === folder),
  );
  const byId = (wanted: string | undefined) =>
    found.find(({ id }) => id === wanted);
  const workspace = holder ?? byId(chosen) ?? byId(open) ?? found[0];
  const named = naming && !holder ? undefined : workspace;

  function choose(id: string) {
    setChosen(id);
    setNaming(false);
  }

  async function create(name: string) {
    const created = await ask("workspace.create", { name });
    if (created?.ok) choose(created.value.id);
  }

  return (
    <div className="manage" aria-busy={busy}>
      <nav className="manage-list">
        <WorkspaceList workspaces={found} shown={named} onChoose={choose} />
        {named && (
          <button
            type="button"
            className="new-workspace"
            onClick={() => setNaming(true)}
          >
            <Plus size={16} />
            New workspace
          </button>
        )}
      </nav>
      <main className="manage-page">
        <Problems problems={problems} onRetry={retry} />
        {named && (
          <WorkspaceDetails
            key={named.id}
            workspace={named}
            busy={busy}
            folder={folder}
            onFolderFocused={() => {
              choose(named.id);
              forgetFolder();
            }}
            ask={ask}
          />
        )}
        {listed && !named && (
          <>
            <h1>New workspace</h1>
            <NameForm
              label="Name the workspace"
              submit="Create workspace"
              onSubmit={create}
              onCancel={workspace && (() => setNaming(false))}
            />
          </>
        )}
      </main>
    </div>
  );
}

/** The linked folder that the desktop part opens the page at. */
function useFolderInAddress() {
  const [folder, setFolder] = useState(folderInAddress);
  useEffect(() => {
    const follow = () => {
      if (folderInAddress() !== "") setFolder(folderInAddress());
    };
    addEventListener("hashchange", follow);
    return () => removeEventListener("hashchange", follow);
  }, []);

  function forgetFolder(): void {
    setFolder("");
    window.location.hash = "";
  }

  return { folder, forgetFolder };
}

const folderInAddress = () => window.location.hash.slice(1);

function WorkspaceList(props: {
  workspaces: Workspace[];
  shown: Workspace | undefined;
  onChoose: (workspace: string) => void;
}) {
  return (
    <ul aria-label="Workspaces" className="workspace-entries">
      {props.workspaces.map((each) => (
        <WorkspaceEntry
          key={each.id}
          workspace={each}
          isShown={each === props.shown}
          onChoose={() => props.onChoose(each.id)}
        />
      ))}
    </ul>
  );
}

function WorkspaceEntry(props: {
  workspace: Workspace;
  isShown: boolean;
  onChoose: () => void;
}) {
  const { workspace, isShown } = props;
  const entry = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (isShown) entry.current?.scrollIntoView({ block: "nearest" });
  }, [isShown]);
  return (
    <li ref={entry}>
      <button
        type="button"
        className="workspace-entry"
        aria-current={isShown || undefined}
        onClick={props.onChoose}
      >
        <span className="workspace-name">{workspace.name}</span>
        <small>{folderCount(workspace.repositories)}</small>
      </button>
    </li>
  );
}

function WorkspaceDetails(props: {
  workspace: Workspace;
  busy: boolean;
  folder: string;
  onFolderFocused: () => void;
  ask: Ask;
}) {
  const { workspace, ask } = props;
  const { id, repositories } = workspace;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => restoreLostFocus(heading), []);
  useRestoreLostFocusAfter(props.busy, heading);
  return (
    <>
      <WorkspaceHeader
        workspace={workspace}
        busy={props.busy}
        folderWanted={repositories.some(({ id }) => id === props.folder)}
        headingRef={heading}
        ask={ask}
      />
      <p className="hint">
        Your folders stay where they are. Nothing is written to them here.
      </p>
      <ul aria-label="Folders" className="folders">
        {repositories.map((repository) => (
          <Folder
            key={repository.id}
            repository={repository}
            isWanted={repository.id === props.folder}
            onFocused={props.onFolderFocused}
            ask={ask}
          />
        ))}
      </ul>
      <div className="folder link-folder">
        <FolderPlus size={18} />
        <div className="folder-text">
          <span className="folder-name">Link a folder</span>
          <small>A repository or any other directory</small>
        </div>
        <button
          type="button"
          className="folder-button"
          aria-label="Choose a folder to link"
          onClick={() => ask("workspace.link", { workspace: id })}
        >
          Choose…
        </button>
      </div>
      <button
        type="button"
        className="primary open-workspace"
        onClick={() => ask("workspace.open", { workspace: id })}
      >
        Open workspace
      </button>
    </>
  );
}

function WorkspaceHeader(props: {
  workspace: Workspace;
  busy: boolean;
  folderWanted: boolean;
  headingRef: RefObject<HTMLHeadingElement | null>;
  ask: Ask;
}) {
  const { workspace, folderWanted, ask } = props;
  const [renaming, setRenaming] = useState(false);
  const renameButton = useRef<HTMLButtonElement>(null);
  const removal = useRef<HTMLDialogElement>(null);
  useRestoreLostFocusAfter(renaming, renameButton);
  // Nothing outside an open dialog takes the focus, so it closes before the
  // folder's effect gives the folder the focus.
  useLayoutEffect(() => {
    if (folderWanted) removal.current?.close();
  }, [folderWanted]);

  async function rename(name: string) {
    const params = { workspace: workspace.id, name };
    const renamed = await ask("workspace.rename", params);
    if (renamed?.ok) setRenaming(false);
  }

  if (renaming) {
    return (
      <NameForm
        label="Rename the workspace"
        name={workspace.name}
        submit="Save"
        onSubmit={rename}
        onCancel={() => setRenaming(false)}
      />
    );
  }
  return (
    <header className="workspace-header">
      <h1 ref={props.headingRef} tabIndex={-1}>
        {workspace.name}
      </h1>
      <IconButton
        ref={renameButton}
        label="Rename"
        onClick={() => setRenaming(true)}
      >
        <Pencil size={18} />
      </IconButton>
      <IconButton
        label="Remove workspace"
        onClick={() => removal.current?.showModal()}
      >
        <Trash size={18} />
      </IconButton>
      <ConfirmRemoval
        dialogRef={removal}
        name={workspace.name}
        busy={props.busy}
        onRemove={() => ask("workspace.remove", { workspace: workspace.id })}
      />
    </header>
  );
}

function ConfirmRemoval(props: {
  dialogRef: RefObject<HTMLDialogElement | null>;
  name: string;
  busy: boolean;
  onRemove: () => void;
}) {
  const { busy, onRemove } = props;
  function submit(event: SubmitEvent) {
    if (busy) event.preventDefault();
    else onRemove();
  }
  return (
    <dialog
      className="removal"
      ref={props.dialogRef}
      aria-labelledby="removal"
      aria-describedby="removal-effect"
    >
      <h2 id="removal">Remove {props.name}?</h2>
      <p id="removal-effect">
        The app forgets this workspace. Its folders stay where they are, and no
        file in them is changed.
      </p>
      <form method="dialog" onSubmit={submit}>
        <button type="button" onClick={() => props.dialogRef.current?.close()}>
          Cancel
        </button>
        <button type="submit" className="primary" aria-disabled={busy}>
          Remove
        </button>
      </form>
    </dialog>
  );
}

function Folder(props: {
  repository: Repository;
  isWanted: boolean;
  onFocused: () => void;
  ask: Ask;
}) {
  const { isWanted, onFocused, ask } = props;
  const { id, name, path, state } = props.repository;
  const isMissing = state === "missing";
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (!isWanted) return;
    row.current?.focus();
    onFocused();
  }, [isWanted, onFocused]);
  return (
    <li ref={row} className="folder" tabIndex={-1}>
      {isMissing ? (
        <TriangleExclamationPoint size={18} className="warning" />
      ) : (
        <FolderGit2 size={18} />
      )}
      <div className="folder-text">
        <span className="folder-name">{name}</span>
        <code className="folder-path">
          {path}
          {isMissing && " can't be found"}
        </code>
      </div>
      {isMissing && (
        <button
          type="button"
          className="folder-button"
          aria-label={`Locate ${name}`}
          onClick={() => ask("workspace.locate", { repository: id })}
        >
          Locate…
        </button>
      )}
      <IconButton
        label={`Unlink ${name}`}
        onClick={() => ask("workspace.unlink", { repository: id })}
      >
        <LinkBroken size={18} />
      </IconButton>
    </li>
  );
}

function NameForm(props: {
  label: string;
  name?: string;
  submit: string;
  onSubmit: (name: string) => void;
  onCancel: (() => void) | undefined;
}) {
  const [name, setName] = useState(props.name ?? "");
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);

  function submit(event: SubmitEvent) {
    event.preventDefault();
    props.onSubmit(name);
  }

  return (
    <form
      className="name-form"
      onSubmit={submit}
      onKeyDown={({ key }) => key === "Escape" && props.onCancel?.()}
    >
      <label>
        {props.label}
        <input
          ref={field}
          value={name}
          onChange={(event) => setName(event.target.value)}
          required
          pattern=".*\S.*"
          title="Type a name for the workspace."
        />
      </label>
      <button type="submit" className="primary">
        {props.submit}
      </button>
      {props.onCancel && (
        <button type="button" onClick={props.onCancel}>
          Cancel
        </button>
      )}
    </form>
  );
}
