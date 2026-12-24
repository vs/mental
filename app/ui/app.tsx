import { RiFolderAddLine } from "@remixicon/react";
import { type SubmitEvent, useCallback, useEffect, useState } from "react";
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
  const { listed, failure, busy, ask } = useWorkspaces(host);
  const [chosen, setChosen] = useState<string>();
  const [naming, setNaming] = useState(false);
  const { found, problems } = listed ?? { found: [], problems: [] };
  const workspace = found.find(({ id }) => id === chosen) ?? found[0];

  async function create(name: string) {
    const created = await ask("workspace.create", { name });
    if (!created.ok) return;
    setChosen(created.value.id);
    setNaming(false);
  }

  return (
    <div className="app" inert={busy}>
      <header className="title-bar">{workspace?.name ?? "Mental"}</header>
      {workspace && (
        <Sidebar
          workspaces={found}
          workspace={workspace}
          onChoose={setChosen}
          onNew={() => setNaming(true)}
          onLocate={(repository) => ask("workspace.locate", { repository })}
          onUnlink={(repository) => ask("workspace.unlink", { repository })}
        />
      )}
      <main>
        <Problems problems={failure ? [...problems, failure] : problems} />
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

/** The workspaces as last listed, and a way to ask for a change to them. */
function useWorkspaces(host: Host) {
  const [listed, setListed] = useState<Result<"workspace.list">>();
  const [failure, setFailure] = useState<HostError>();
  const [busy, setBusy] = useState(false);

  const list = useCallback(async () => {
    const reply = await host.request("workspace.list", {});
    if (reply.ok) setListed(reply.value);
    else setFailure(reply.error);
  }, [host]);

  useEffect(() => {
    list();
  }, [list]);

  async function ask<N extends RequestName>(
    name: N,
    params: Params<N>,
  ): Promise<Reply<Result<N>>> {
    setBusy(true);
    const reply = await host.request(name, params);
    setFailure(reply.ok ? undefined : reply.error);
    await list();
    setBusy(false);
    return reply;
  }

  return { listed, failure, busy, ask };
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
