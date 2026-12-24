import {
  type Ref,
  type SubmitEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type {
  Host,
  HostError,
  Params,
  Reply,
  RequestName,
  Result,
} from "../host/contract.ts";
import { useRestoreLostFocusAfter } from "./lost-focus.ts";
import { type OpenFiles, useOpenFiles } from "./open-files.ts";
import { Sidebar } from "./sidebar.tsx";
import { OpenTabs } from "./tabs.tsx";

export function App({ host }: { host: Host }) {
  const { listed, found, problems, busy, ask, retry, list } =
    useWorkspaces(host);
  const [chosen, setChosen] = useState<string>();
  const [naming, setNaming] = useState(false);
  const repositories = useRef<HTMLUListElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  useRestoreLostFocusAfter(busy, repositories, nameField);
  useRestoreLostFocusAfter(naming, repositories, nameField);
  const workspace = found.find(({ id }) => id === chosen) ?? found[0];
  const files = useOpenFiles(host, workspace, list);

  async function create(name: string) {
    const created = await ask("workspace.create", { name });
    if (!created?.ok) return;
    setChosen(created.value.id);
    setNaming(false);
  }

  return (
    <div className="app" aria-busy={busy}>
      <header className="title-bar">{workspace?.name ?? "Mental"}</header>
      {workspace && (
        <Sidebar
          workspaces={found}
          shown={workspace}
          onChoose={setChosen}
          repositoriesRef={repositories}
          onNew={() => setNaming(true)}
          naming={naming}
          files={files}
          onLink={() => ask("workspace.link", { workspace: workspace.id })}
          {...repositoryActions(ask, files)}
        />
      )}
      <main>
        <Problems problems={problems} onRetry={retry} />
        {workspace && !naming && (
          <OpenTabs
            files={files}
            repositories={workspace.repositories}
            focusAfterLast={repositories}
          />
        )}
        {listed && (naming || !workspace) && (
          <NewWorkspace
            nameRef={nameField}
            onCreate={create}
            onCancel={workspace && (() => setNaming(false))}
          />
        )}
      </main>
    </div>
  );
}

function repositoryActions(
  ask: ReturnType<typeof useWorkspaces>["ask"],
  files: OpenFiles,
) {
  return {
    async onLocate(repository: string) {
      const located = await ask("workspace.locate", { repository });
      files.relist(repository);
      if (located?.ok && located.value) files.closeLibraryFiles(repository);
    },
    async onUnlink(repository: string) {
      const unlinked = await ask("workspace.unlink", { repository });
      if (unlinked?.ok) files.forget(repository);
    },
    async onTrust(repository: string) {
      const trusted = await ask("workspace.trust", { repository });
      if (trusted?.ok) files.relist(repository);
    },
  };
}

function useWorkspaces(host: Host) {
  const [listed, setListed] = useState<Result<"workspace.list">>();
  const [unread, setUnread] = useState<HostError>();
  const [refusal, setRefusal] = useState<HostError>();
  const [busy, setBusy] = useState(false);

  const newest = useRef(0);

  const list = useCallback(async () => {
    const turn = ++newest.current;
    const reply = await host.request("workspace.list", {});
    if (turn !== newest.current) return;
    if (reply.ok) setListed(reply.value);
    setUnread(reply.ok ? undefined : reply.error);
  }, [host]);

  useEffect(() => {
    list();
  }, [list]);

  async function runUnlessBusy<T>(
    work: () => Promise<T>,
  ): Promise<T | undefined> {
    if (busy) return undefined;
    setBusy(true);
    const result = await work();
    setBusy(false);
    return result;
  }

  function ask<N extends RequestName>(
    name: N,
    params: Params<N>,
  ): Promise<Reply<Result<N>> | undefined> {
    return runUnlessBusy(async () => {
      const reply = await host.request(name, params);
      setRefusal(reply.ok ? undefined : reply.error);
      await list();
      return reply;
    });
  }

  return {
    listed: listed !== undefined,
    found: listed?.found ?? [],
    problems: [...(listed?.problems ?? []), refusal, unread].filter(
      (each) => each !== undefined,
    ),
    busy,
    ask,
    list,
    retry: unread && (() => runUnlessBusy(list)),
  };
}

function Problems(props: {
  problems: HostError[];
  onRetry: (() => void) | undefined;
}) {
  const messages = new Set(props.problems.map(({ message }) => message));
  return (
    <>
      <div role="alert">
        {[...messages].map((message) => (
          <p key={message} className="problem">
            {message}
          </p>
        ))}
      </div>
      {props.onRetry && (
        <button type="button" onClick={props.onRetry}>
          Try again
        </button>
      )}
    </>
  );
}

function NewWorkspace(props: {
  nameRef: Ref<HTMLInputElement>;
  onCreate: (name: string) => void;
  onCancel: (() => void) | undefined;
}) {
  const [name, setName] = useState("");

  function submit(event: SubmitEvent) {
    event.preventDefault();
    props.onCreate(name);
  }

  return (
    <form className="new-workspace" onSubmit={submit}>
      <label>
        Name the workspace
        <input
          ref={props.nameRef}
          value={name}
          onChange={(event) => setName(event.target.value)}
          required
          pattern=".*\S.*"
          title="Type a name for the workspace."
        />
      </label>
      <button type="submit" className="primary">
        Create workspace
      </button>
      {props.onCancel && (
        <button type="button" onClick={props.onCancel}>
          Cancel
        </button>
      )}
    </form>
  );
}
