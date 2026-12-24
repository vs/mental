import {
  RiArrowDownSLine,
  RiArrowRightSLine,
  RiBookShelfLine,
} from "@remixicon/react";
import { useMemo, useRef } from "react";
import type { Libraries, Repository } from "../host/contract.ts";
import type { Answer } from "./answers.ts";
import { useRestoreLostFocusAfter } from "./lost-focus.ts";
import type { OpenFiles } from "./open-files.ts";
import { Problem } from "./problem.tsx";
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
  onTrust: (repository: string) => void;
}) {
  const { files, repository, onTrust } = props;
  const { libraries } = files;
  const { id, name } = repository;
  const label = `Libraries of ${name}`;
  const open = libraries.openFolders(id).has("");
  const answer = open ? libraries.answers.get(id) : undefined;
  const found = answer?.value?.found;
  const shown = useMemo(() => libraryFiles(found ?? []), [found]);
  const selected = useSelectedPath(files.tabs, id, shown);
  const toggle = useRef<HTMLButtonElement>(null);
  useRestoreLostFocusAfter(answer?.error !== undefined, toggle);
  useRestoreLostFocusAfter((answer?.value?.problems ?? []).length > 0, toggle);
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
      {open && (
        <div role="status">
          {!answer && <p className="no-files">Listing libraries</p>}
        </div>
      )}
      <LibraryProblems
        answer={answer}
        name={name}
        onList={() => libraries.list(id)}
        onTrust={() => onTrust(id)}
      />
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

function LibraryProblems(props: {
  answer: Answer<Libraries> | undefined;
  name: string;
  onList: () => void;
  onTrust: () => void;
}) {
  const { answer, name, onList, onTrust } = props;
  const list = { label: `List libraries of ${name} again`, onClick: onList };
  const trust = { label: `Trust ${name}`, onClick: onTrust };
  return (
    <>
      {answer?.error && (
        <Problem message={answer.error.message} button={list} />
      )}
      {answer?.value?.problems.map(
        ({ message, command, cargoMessage, asksTrust }) => (
          <Problem
            key={message}
            message={message}
            command={command}
            cargoMessage={cargoMessage}
            button={asksTrust ? trust : undefined}
          />
        ),
      )}
    </>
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
