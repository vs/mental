import {
  FolderGit2,
  FolderMinus,
  FolderPlus,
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
import {
  CommandButton,
  TextCommandButton,
  WindowCommands,
} from "./command-button.tsx";
import { manageCommands } from "./commands.ts";
import { useLastInput } from "./last-input.ts";
import { restoreLostFocus, useRestoreLostFocusAfter } from "./lost-focus.ts";
import { Palette } from "./palette.tsx";
import { labelOf } from "./state/tabs.ts";
import { useCommands } from "./use-commands.ts";
import { folderCount } from "./wording.ts";
import { Problems, useWorkspaces } from "./workspaces.tsx";

/** Names workspaces, and adds folders to them. */
export function ManageWorkspaces({ host }: { host: Host }) {
  const managed = useManaged(host);
  const { found, named, busy, commands, choose } = managed;
  const page = useRef<HTMLElement>(null);
  useCommands(host, "manage", commands);
  useLastInput();
  return (
    <WindowCommands value={commands}>
      <div className="manage" aria-busy={busy}>
        <nav className="manage-list">
          <WorkspaceList workspaces={found} shown={named} onChoose={choose} />
          {named && (
            <TextCommandButton id="workspace.new" className="new-workspace">
              <Plus size={16} />
              New workspace
            </TextCommandButton>
          )}
        </nav>
        <main ref={page} className="manage-page" tabIndex={-1}>
          <Problems problems={managed.problems} onRetry={managed.retry} />
          {named && (
            <WorkspaceDetails key={named.id} workspace={named} {...managed} />
          )}
          {managed.listed && !named && (
            <>
              <h1>New workspace</h1>
              <NameForm
                label="Name the workspace"
                submit="Create workspace"
                onSubmit={managed.create}
                onCancel={managed.stopNaming}
              />
            </>
          )}
        </main>
        {managed.showsAll && (
          <Palette
            commands={commands}
            onClose={managed.hideAll}
            focusAfterwards={[page]}
          />
        )}
      </div>
    </WindowCommands>
  );
}

/** The workspaces, which of them is shown, and what can be done with it. */
function useManaged(host: Host) {
  const known = useWorkspaces(host);
  const { found, open, ask } = known;
  const [chosen, setChosen] = useState<string>();
  const [naming, setNaming] = useState(false);
  const [renamed, setRenamed] = useState<string>();
  const [showsAll, setShowsAll] = useState(false);
  const removal = useRef<HTMLDialogElement>(null);
  const { folder, forgetFolder } = useFolderInAddress();

  const holder = holderOf(folder, found);
  const workspace =
    holder ?? withId(found, chosen) ?? withId(found, open) ?? found[0];
  const named = naming && !holder ? undefined : workspace;
  const isRenaming = named !== undefined && named.id === renamed;

  function choose(id: string) {
    setChosen(id);
    setNaming(false);
    setRenamed(undefined);
  }

  const commands = manageCommands({
    workspace: named,
    isRenaming,
    onShowCommands: () => setShowsAll(!showsAll),
    onNew() {
      setRenamed(undefined);
      setNaming(true);
    },
    onRename: () => setRenamed(named?.id),
    onRemove: () => removal.current?.showModal(),
    ...requestsOf(known),
  });

  return {
    ...known,
    commands,
    named,
    choose,
    create: (name: string) =>
      ask("workspace.create", { name })?.then(
        (created) => created.ok && choose(created.value.id),
      ),
    stopNaming: workspace && (() => setNaming(false)),
    isRenaming,
    stopRenaming: () => setRenamed(undefined),
    removal,
    folder,
    showFolder(id: string) {
      choose(id);
      forgetFolder();
    },
    showsAll,
    hideAll: () => setShowsAll(false),
  };
}

const withId = (found: Workspace[], wanted: string | null | undefined) =>
  found.find(({ id }) => id === wanted);

const holderOf = (folder: string, found: Workspace[]) =>
  found.find(({ repositories }) =>
    repositories.some(({ id }) => id === folder),
  );

const requestsOf = ({ busy, ask }: ReturnType<typeof useWorkspaces>) => ({
  isBusy: busy,
  onAddFolder: (workspace: string) => ask("workspace.add", { workspace }),
  onOpen: (workspace: string) => ask("workspace.open", { workspace }),
  onLocate: (repository: string) => ask("workspace.locate", { repository }),
  onRemoveFolder: (repository: string) => ask("workspace.drop", { repository }),
});

type Managed = ReturnType<typeof useManaged>;

/** The added folder that the desktop part opens the page at. */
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

type Details = Managed & { workspace: Workspace };

function WorkspaceDetails(props: Details) {
  const { repositories } = props.workspace;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => restoreLostFocus(heading), []);
  useRestoreLostFocusAfter(props.busy, heading);
  return (
    <>
      <WorkspaceHeader
        folderWanted={repositories.some(({ id }) => id === props.folder)}
        headingRef={heading}
        {...props}
      />
      <p id="folders-stay" className="hint">
        Your folders stay where they are, also those you remove from the
        workspace. Nothing here changes or deletes a file in them.
      </p>
      <ul aria-label="Folders" className="folders">
        {repositories.map((repository) => (
          <Folder
            key={repository.id}
            repository={repository}
            called={labelOf(repository, repositories)}
            isWanted={repository.id === props.folder}
            onFocused={() => props.showFolder(props.workspace.id)}
          />
        ))}
      </ul>
      <div className="folder add-folder">
        <FolderPlus size={18} />
        <div className="folder-text">
          <span className="folder-name">Add a folder</span>
          <small>A repository or any other directory</small>
        </div>
        <TextCommandButton
          id="folder.add"
          className="folder-button"
          aria-label="Choose a folder to add"
        >
          Choose…
        </TextCommandButton>
      </div>
      <TextCommandButton id="workspace.open" className="primary open-workspace">
        Open workspace
      </TextCommandButton>
    </>
  );
}

function WorkspaceHeader(
  props: Details & {
    folderWanted: boolean;
    headingRef: RefObject<HTMLHeadingElement | null>;
  },
) {
  const { workspace, isRenaming, stopRenaming, folderWanted, ask, removal } =
    props;
  const renameButton = useRef<HTMLButtonElement>(null);
  useRestoreLostFocusAfter(isRenaming, renameButton);
  // Nothing outside an open dialog takes the focus, so it closes before the
  // folder's effect gives the folder the focus.
  useLayoutEffect(() => {
    if (folderWanted) removal.current?.close();
  }, [folderWanted, removal]);

  async function rename(name: string) {
    const params = { workspace: workspace.id, name };
    const renamed = await ask("workspace.rename", params);
    if (renamed?.ok) stopRenaming();
  }

  if (isRenaming) {
    return (
      <NameForm
        label="Rename the workspace"
        name={workspace.name}
        submit="Save"
        onSubmit={rename}
        onCancel={stopRenaming}
      />
    );
  }
  return (
    <header className="workspace-header">
      <h1 ref={props.headingRef} tabIndex={-1}>
        {workspace.name}
      </h1>
      <CommandButton ref={renameButton} id="workspace.rename" label="Rename">
        <Pencil size={18} />
      </CommandButton>
      <CommandButton id="workspace.remove" label="Remove workspace">
        <Trash size={18} />
      </CommandButton>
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
      <h2 id="removal">Remove the workspace {props.name}?</h2>
      <p id="removal-effect">
        The app forgets this workspace. Its folders stay where they are, and no
        file in them is changed or deleted.
      </p>
      <form method="dialog" onSubmit={submit}>
        <button type="button" onClick={() => props.dialogRef.current?.close()}>
          Cancel
        </button>
        <button type="submit" className="primary" aria-disabled={busy}>
          Remove workspace
        </button>
      </form>
    </dialog>
  );
}

function Folder(props: {
  repository: Repository;
  /** Its name, or what tells it from another folder of the same name. */
  called: string;
  isWanted: boolean;
  onFocused: () => void;
}) {
  const { called, isWanted, onFocused } = props;
  const { id, name, path, shownPath, state } = props.repository;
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
          <span title={path} aria-hidden="true">
            {shownPath}
          </span>
          <span className="only-spoken">{path}</span>
          {isMissing && " can't be found"}
        </code>
      </div>
      {isMissing && (
        <TextCommandButton
          id={`folder.locate:${id}`}
          className="folder-button"
          aria-label={`Locate ${called}`}
        >
          Locate…
        </TextCommandButton>
      )}
      <CommandButton
        id={`folder.remove:${id}`}
        label={`Remove ${called} from the workspace`}
        describedBy="folders-stay"
      >
        <FolderMinus size={18} />
      </CommandButton>
    </li>
  );
}

function NameForm(props: {
  label: string;
  name?: string;
  submit: string;
  onSubmit: (name: string) => Promise<unknown> | undefined;
  onCancel: (() => void) | undefined;
}) {
  const [name, setName] = useState(props.name ?? "");
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    const { submitter } = event;
    await props.onSubmit(name);
    // Of a name that was accepted, the field is gone.
    if (document.activeElement === submitter) field.current?.focus();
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
