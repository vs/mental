import type { OpenFile, Repository } from "../../host/contract.ts";
import { nameFrom, shownName } from "../../host/raw-name.ts";
import { isTooLong, TOO_LONG, webAddress } from "../../host/web-address.ts";
import { isMarkdown } from "./markdown.ts";
import { isLibraryFile } from "./tabs.ts";

/** Where a link or an image of a Markdown file leads. */
export type Target =
  | FileTarget
  | { kind: "web"; address: string }
  | { kind: "refused"; why: string };

export interface FileTarget {
  kind: "file";
  file: OpenFile;
  /** Counted from 0. */
  line?: number;
  /** The anchor of a heading, for a Markdown file. */
  heading?: string;
}

type Folder = Pick<Repository, "id" | "path">;

const refused = (why: string): Target => ({ kind: "refused", why });

/** What anybody wrote in the file `from`, as the one thing that it can mean. */
export function targetOf(
  address: string,
  from: OpenFile,
  repositories: Folder[],
): Target {
  if (address === "") return refused("There is no address here.");
  if (isTooLong(address)) return refused(TOO_LONG);
  if (CONTROL.test(address)) return refused(UNNAMEABLE);
  const scheme = SCHEME.exec(address)?.[0].toLowerCase();
  if (scheme === "https:") {
    const web = webAddress(address);
    return "why" in web ? refused(web.why) : { kind: "web", ...web };
  }
  if (scheme) {
    return refused(
      `The app opens no addresses that start with ${scheme} but only those that start with https:, and files.`,
    );
  }
  if (address.startsWith("//")) {
    return refused(
      "This address names a server, but doesn't start with https:, so the app doesn't open it.",
    );
  }
  return fileTarget(address, from, repositories);
}

const CONTROL = /\p{Cc}/u;
const UNNAMEABLE =
  "This address holds a character that no file's name has here, so the app doesn't open it.";
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const LINE = /^L(\d{1,9})(?:C\d+)?(?:-L?\d+(?:C\d+)?)?$/;

function fileTarget(
  address: string,
  from: OpenFile,
  repositories: Folder[],
): Target {
  const [, path, fragment = ""] = /^([^?#]*)[^#]*#?(.*)$/s.exec(
    address,
  ) as unknown as [string, string, string];
  const file = path === "" ? from : fileAt(path, from, repositories);
  if ("kind" in file) return file;
  const [, line] = LINE.exec(fragment) ?? [];
  if (line) return { kind: "file", file, line: Math.max(Number(line) - 1, 0) };
  const heading = isMarkdown(file.path) && decoded(fragment);
  return { kind: "file", file, ...(heading && { heading }) };
}

/** What the user is told before following it. */
export function leadsTo(
  target: Target,
  repositories: Pick<Repository, "id" | "name">[],
): string {
  if (target.kind === "web") return target.address;
  if (target.kind === "refused") return target.why;
  const { file, line, heading } = target;
  const holder = repositories.find(({ id }) => id === file.repository);
  const path = isLibraryFile(file) ? file.path : `${holder?.name}/${file.path}`;
  if (line !== undefined) return `${shownName(path)}, line ${line + 1}`;
  return shownName(heading ? `${path}#${heading}` : path);
}

/** By the names alone: whether it may be read is for the app's other part. */
function fileAt(
  path: string,
  from: OpenFile,
  repositories: Folder[],
): OpenFile | Target {
  const names = path.split("/").map(decoded);
  if (names.some((name) => /[/\p{Cc}]/u.test(name))) return refused(UNNAMEABLE);
  const inLibrary = isLibraryFile(from);
  if (inLibrary && names[0] === "") {
    return refused(
      "This address starts at the root of the library's repository, which the app doesn't know.",
    );
  }
  if (["", ".", ".."].includes(names.at(-1) as string)) {
    return refused("This address leads to a folder, and the app opens files.");
  }
  const { path: root } = repositories.find(
    ({ id }) => id === from.repository,
  ) as Folder;
  const start = inLibrary ? from.path : `${root}/${from.path}`;
  const folder =
    names[0] === "" ? root : start.slice(0, start.lastIndexOf("/"));
  const whole = joined(folder, names);
  if (inLibrary) return { repository: from.repository, path: whole };
  const holder = innermost(whole, repositories);
  if (!holder) {
    return refused(
      "This address leads out of the repositories of this workspace. Add the one that holds the file in Manage Workspaces.",
    );
  }
  return { repository: holder.id, path: whole.slice(holder.path.length + 1) };
}

function joined(folder: string, names: string[]): string {
  const reached = folder.split("/").slice(1);
  for (const name of names) {
    if (name === "..") reached.pop();
    else if (name !== "" && name !== ".") reached.push(name);
  }
  return `/${reached.join("/")}`;
}

function innermost(path: string, repositories: Folder[]): Folder | undefined {
  return repositories
    .filter((each) => path.startsWith(`${each.path}/`))
    .toSorted((one, other) => other.path.length - one.path.length)[0];
}

/** What isn't an encoded byte stands for itself. */
export function decoded(text: string): string {
  const encoder = new TextEncoder();
  const bytes = text
    .split(/(%[0-9a-f]{2})/i)
    .flatMap((part, at) =>
      at % 2 === 1
        ? [Number.parseInt(part.slice(1), 16)]
        : [...encoder.encode(part)],
    );
  return nameFrom(Uint8Array.from(bytes));
}
