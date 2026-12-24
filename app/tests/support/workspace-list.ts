import type { HostError, Workspace } from "../../host/contract.ts";
import type { Answers, LiveAnswers } from "./recorded-host.ts";

/** An answer to `workspace.list`, with the first workspace open. */
export function workspaceList(
  found: Workspace[],
  problems: HostError[] = [],
  open = found[0]?.id ?? null,
): ReturnType<Answers["workspace.list"]> {
  return { ok: true, value: { found, open, problems } };
}

/** Answers that switch to the workspace asked for, and first open the first. */
export function switchable(
  found: Workspace[],
): Pick<LiveAnswers, "workspace.list" | "workspace.switch"> {
  let open: string | undefined;
  return {
    "workspace.list": () => workspaceList(found, [], open),
    "workspace.switch": ({ workspace }) => {
      open = workspace;
      return { ok: true, value: undefined };
    },
  };
}
