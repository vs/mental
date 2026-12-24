import { RiFolderAddLine } from "@remixicon/react";
import {
  type RefObject,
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
import { Sidebar } from "./sidebar.tsx";

export function App({ host }: { host: Host }) {
  const { listed, failures, unread, busy, ask, retry } = useWorkspaces(host);
  const [chosen, setChosen] = useState<string>();
  const [naming, setNaming] = useState(false);
  const repositories = useRef<HTMLUListElement>(null);
  useFocusAfter(busy, repositories);
  useFocusAfter(naming, repositories);
  const { found, problems } = listed ?? { found: [], problems: [] };
  const workspace = found.find(({ id }) => id === chosen) ?? found[0];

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
          workspace={workspace}
          onChoose={setChosen}
          listRef={repositories}
          onNew={() => setNaming(true)}
          onLocate={(repository) => ask("workspace.locate", { repository })}
          onUnlink={(repository) => ask("workspace.unlink", { repository })}
        />
      )}
      <main>
        <Problems problems={[...problems, ...failures]} />
        {unread && (
          <button type="button" onClick={retry}>
            Try again
          </button>
        )}
        {workspace && !naming && (
          <button
            type="button"
            className="primary"
            onClick={() => ask("workspace.link", { workspace: workspace.id })}
          >
            <RiFolderAddLine size={16} aria-hidden />
            Link a folder
          </button>
        )}
        {listed && (naming || !workspace) && (
          <NewWorkspace
            onCreate={create}
            onCancel={workspace && (() => setNaming(false))}
          />
        )}
      </main>
    </div>
  );
}

/**
 * The workspaces as last listed, and a way to ask for a change to them. While
 * one request runs, another is ignored.
 */
function useWorkspaces(host: Host) {
  const [listed, setListed] = useState<Result<"workspace.list">>();
  const [unread, setUnread] = useState<HostError>();
  const [refusal, setRefusal] = useState<HostError>();
  const [busy, setBusy] = useState(false);

  const list = useCallback(async () => {
    const reply = await host.request("workspace.list", {});
    if (reply.ok) setListed(reply.value);
    setUnread(reply.ok ? undefined : reply.error);
  }, [host]);

  useEffect(() => {
    list();
  }, [list]);

  async function run<T>(work: () => Promise<T>): Promise<T | undefined> {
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
    return run(async () => {
      const reply = await host.request(name, params);
      setRefusal(reply.ok ? undefined : reply.error);
      await list();
      return reply;
    });
  }

  const failures = [refusal, unread].filter((each) => each !== undefined);
  return { listed, failures, unread, busy, ask, retry: () => run(list) };
}

/** Focuses `target` when the control in use goes away as `active` ends. */
function useFocusAfter(
  active: boolean,
  target: RefObject<HTMLElement | null>,
): void {
  useEffect(() => {
    if (!active) return;
    return () => {
      if (document.activeElement === document.body) target.current?.focus();
    };
  }, [active, target]);
}

function Problems({ problems }: { problems: HostError[] }) {
  return (
    <div role="alert">
      {problems.map(({ message }) => (
        <p key={message} className="problem">
          {message}
        </p>
      ))}
    </div>
  );
}

function NewWorkspace(props: {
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
