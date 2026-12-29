import {
  CircleCheck,
  CircleSlash,
  TriangleExclamationPoint,
} from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
import type { Host, Model, Repository, Workspace } from "../host/contract.ts";
import { useRefusal } from "./refusal.ts";
import { StateText } from "./state-text.tsx";

/** How the models of the workspace are, by the folder of their repository. */
export function useModels(host: Host, workspace: Workspace | undefined) {
  const [models, setModels] = useState<ReadonlyMap<string, Model>>(new Map());
  const { refusal, ask } = useRefusal();

  useEffect(() => {
    const stops = [
      host.on("model.changed", (model) =>
        setModels((held) => new Map(held).set(model.path, model)),
      ),
      // It is another model now, which is told of once it is read.
      host.on("build.changed", ({ path }) =>
        setModels((held) => new Map([...held].filter(([at]) => at !== path))),
      ),
    ];
    return () => {
      for (const stop of stops) stop();
    };
  }, [host]);

  const read = useEffectEvent((id: string) =>
    ask(() => host.request("model.read", { workspace: id })),
  );
  // Asked again with each list: a repository can be added or located by then.
  useEffect(() => {
    if (workspace) read(workspace.id);
  }, [workspace]);

  const inWorkspace = (workspace?.repositories ?? []).flatMap(
    ({ path }) => models.get(path) ?? [],
  );
  const unreadable = inWorkspace.filter(
    (model) => model.state === "unreadable",
  );
  return {
    of: ({ path }: Repository) => models.get(path),
    problems: refusal ? [refusal.error, ...unreadable] : unreadable,
    readAgain: () => workspace && read(workspace.id),
  };
}

/** What is wrong with a model, beside its Build button. */
const MARKS: Record<Model["state"], string | undefined> = {
  none: undefined,
  current: undefined,
  "out-of-date": "out of date",
  "may-be-incomplete": "may be incomplete",
  "built-outside": "built outside",
  unreadable: "can't be read",
};

export function ModelMark({ model }: { model: Model | undefined }) {
  const mark = model && MARKS[model.state];
  return (
    mark && (
      <small className="model-mark" title={mark}>
        {mark}
      </small>
    )
  );
}

/**
 * How the chosen repository's model is, at the window's bottom right. There
 * from the start, or a screen reader wouldn't say its first words.
 */
export function ModelPiece({ model }: { model: Model | undefined }) {
  return (
    <div role="status" aria-label="Model">
      {model && (
        <span className="server-state">
          <PieceIcon state={model.state} />
          <StateText>{textOf(model)}</StateText>
        </span>
      )}
    </div>
  );
}

function PieceIcon({ state }: { state: Model["state"] }) {
  if (state === "none") return <CircleSlash size={14} />;
  if (state === "current") return <CircleCheck size={14} />;
  return <TriangleExclamationPoint size={14} className="warning" />;
}

const builtAtFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

function textOf(model: Model): string {
  switch (model.state) {
    case "none":
      return "No model";
    case "current":
      return "Model up to date";
    case "out-of-date":
      return "Model out of date";
    case "may-be-incomplete":
      return "Model may be incomplete";
    case "built-outside":
      return `Model built outside the app on ${builtAtFormat.format(model.builtAt)}`;
    case "unreadable":
      return "Model can't be read";
  }
}
