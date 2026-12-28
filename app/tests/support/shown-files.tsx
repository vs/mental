import { expect } from "vitest";
import { type Locator, page } from "vitest/browser";
import type { FileContent, HostError, Reply } from "../../host/contract.ts";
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
    "files.read": ({ path }) => fileReply(disk[path]),
    ...answers,
  });
  // Another repository of the same name has it called by the end of its path.
  const shown = page.getByRole("button", { name: /^(.*\/)?shared$/ });
  await shown.first().click();
  return host;
}

/** The answer to a read of a file: its text, a content or, for none, a gone one. */
export function fileReply(
  held: string | FileContent = { kind: "deleted" },
): Reply<FileContent> {
  const value =
    typeof held === "string"
      ? ({ kind: "text", text: held, highlight: true } as const)
      : held;
  return { ok: true, value };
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

export const shownPage = page.getByRole("document", { name: /^Page of / });
export const shown = () => shownPage.element() as HTMLElement;
export const pageIsRead = () =>
  expect.element(shownPage).toHaveAttribute("aria-busy", "false");

/** Shows these files and opens README.md, until its page is read. */
export async function openReadme(disk: Disk, answers?: Partial<LiveAnswers>) {
  const host = await showFiles(disk, answers);
  await row("README.md").dblClick();
  await pageIsRead();
  return host;
}

/** How far below the top of the page this part of it starts. */
export const depthOf = (part: Locator) =>
  part.element().getBoundingClientRect().top -
  shown().getBoundingClientRect().top;

/** Paragraphs that put what follows out of sight. */
export const FAR = "words\n\n".repeat(60);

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
