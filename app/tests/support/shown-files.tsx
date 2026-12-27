import { expect } from "vitest";
import { page } from "vitest/browser";
import type { FileContent, HostError } from "../../host/contract.ts";
import { App } from "../../ui/app.tsx";
import {
  type LiveAnswers,
  type RecordedHost,
  recorded,
  recordedHost,
  shared,
} from "./recorded-host.ts";
import { show } from "./show.ts";
import "../../ui/theme.css";

export type Disk = Record<string, string | FileContent>;

const paths = (disk: Disk) => Object.keys(disk).sort();

/** Shows the app with the recorded answers, but for these. */
export function showApp(answers: Partial<LiveAnswers>): RecordedHost {
  const host = recordedHost({ ...recorded, ...answers });
  show(<App host={host} />);
  return host;
}

/** Shows the app with `shared` open in the sidebar and these files in it. */
export async function showFiles(
  disk: Disk,
  answers: Partial<LiveAnswers> = {},
): Promise<RecordedHost> {
  const host = showApp({
    "files.list": () => ({ ok: true, value: paths(disk) }),
    "files.read": ({ path }) => ({ ok: true, value: contentOf(disk[path]) }),
    ...answers,
  });
  // Another repository of the same name has it called by the end of its path.
  const shown = page.getByRole("button", { name: /^(.*\/)?shared$/ });
  await shown.first().click();
  return host;
}

function contentOf(held: string | FileContent = { kind: "deleted" }) {
  if (typeof held !== "string") return held;
  return { kind: "text", text: held, highlight: true } as const;
}

export function tellChanged(host: RecordedHost, ...paths: string[]): void {
  host.tell("files.changed", { repository: shared.id, paths });
}

export const row = (name: string) =>
  page.getByRole("treeitem", { name, exact: true });
export const tab = (name: string) =>
  page.getByRole("tab", { name, exact: true });
export const shownTab = page.getByRole("tab", { selected: true });
export const panel = page.getByRole("tabpanel");
export const button = (name: string) =>
  page.getByRole("button", { name, exact: true });

/** Has the page list the same workspaces again, with one more problem to show. */
export async function listAgainWithProblem(
  host: RecordedHost,
  problems: HostError[],
) {
  const message = "A folder is silent.";
  problems.push({ category: "unavailable", message });
  host.tell("workspace.changed", { dropped: [], located: [] });
  await expect.element(page.getByText(message)).toBeVisible();
}
