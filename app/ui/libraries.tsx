import {
  RiArrowDownSLine,
  RiArrowRightSLine,
  RiBookShelfLine,
} from "@remixicon/react";
import { useMemo, useRef } from "react";
import type { Repository } from "../host/contract.ts";
import { useRestoreLostFocusAfter } from "./lost-focus.ts";
import type { OpenFiles } from "./open-files.ts";
import {
  type LibraryFiles,
  libraryFiles,
  librarySections,
} from "./state/libraries.ts";
import type { TabsState } from "./state/tabs.ts";
import { FileTree } from "./tree.tsx";

/** The libraries of a repository, below its files. */
export function RepositoryLibraries(props: {
  files: OpenFiles;
  repository: Repository;
}) {
  const { files, repository } = props;
  const { libraries } = files;
  const { id, name } = repository;
  const label = `Libraries of ${name}`;
  const open = libraries.openFolders(id).has("");
  const answer = open ? libraries.answers.get(id) : undefined;
  const { found, problem } = answer?.value ?? {};
  const shown = useMemo(() => libraryFiles(found ?? []), [found]);
  const selected = useSelectedPath(files.tabs, id, shown);
  const toggle = useRef<HTMLButtonElement>(null);
  useRestoreLostFocusAfter(answer?.error !== undefined, toggle);
  useRestoreLostFocusAfter(shown.paths.length > 0, toggle);
  const Arrow = open ? RiArrowDownSLine : RiArrowRightSLine;

  return (
    <div className="libraries">
      <button
        ref={toggle}
        type="button"
        className="libraries-toggle"
        aria-label={label}
        aria-expanded={open}
        onClick={() => {
          if (!open) libraries.list(id);
          libraries.toggle(id);
        }}
      >
        <Arrow size={14} aria-hidden />
        <RiBookShelfLine size={14} aria-hidden />
        Libraries
      </button>
      {open && !answer && <p className="no-files">Listing libraries</p>}
      {answer?.error && (
        <div role="alert" className="unlisted">
          <p>{answer.error.message}</p>
          <button type="button" onClick={() => libraries.list(id)}>
            List libraries of {name} again
          </button>
        </div>
      )}
      {problem && (
        <div role="alert" className="unlisted">
          <p>{problem.message}</p>
          {problem.command && <code>{problem.command}</code>}
        </div>
      )}
      {shown.paths.length > 0 && (
        <FileTree
          label={label}
          paths={shown.paths}
          open={libraries.openFolders(id)}
          sections={librarySections}
          selected={selected}
          onToggle={(folder) => libraries.toggleFolder(id, folder)}
          onOpen={(path, lasting) => {
            const file = shown.files[shown.paths.indexOf(path)] as string;
            const open = lasting ? files.openLasting : files.openTemporary;
            open({ repository: id, path: file });
          }}
        />
      )}
    </div>
  );
}

/** Where the tree has the file in the tab shown, if it's of this repository. */
function useSelectedPath(
  { tabs, selected }: TabsState,
  repository: string,
  { paths, files }: LibraryFiles,
): string | undefined {
  const file = tabs.find(({ id }) => id === selected);
  return useMemo(
    () =>
      paths[file?.repository === repository ? files.indexOf(file.path) : -1],
    [paths, files, file, repository],
  );
}
