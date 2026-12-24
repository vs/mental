import { type RefObject, useRef } from "react";
import type { Repository } from "../host/contract.ts";
import { useRestoreLostFocusAfter } from "./lost-focus.ts";
import type { OpenFiles } from "./open-files.ts";
import { SourceView, type Spot } from "./source.tsx";
import {
  fileName,
  isLibraryFile,
  shortDetail,
  type Tab,
} from "./state/tabs.ts";
import { TabList, type TabLook, TabPage } from "./tabs.tsx";

const START: Spot = { line: 0, column: 0, scrollTop: 0 };

export function SourceTabs(props: {
  files: OpenFiles;
  repositories: Repository[];
  focusAfterLast: RefObject<HTMLElement | null>[];
}) {
  const { files, repositories, focusAfterLast } = props;
  const { tabs, selected } = files.tabs;
  const withTab = (use: (tab: Tab) => void) => (id: string) =>
    use(tabs.find((tab) => tab.id === id) as Tab);

  return (
    <TabList
      label="Open files"
      tabs={tabs.map((tab) => lookOf(tab, files, repositories))}
      selected={selected}
      focusAfterLast={focusAfterLast}
      onSelect={withTab(files.openTemporary)}
      onKeep={withTab(files.openLasting)}
      onClose={withTab(files.close)}
    />
  );
}

function lookOf(
  tab: Tab,
  files: OpenFiles,
  repositories: Repository[],
): TabLook {
  const { id, path, lasting } = tab;
  const inLibrary = isLibraryFile(tab);
  const deleted = files.contents.get(id)?.value?.kind === "deleted";
  return {
    id,
    name: fileName(path),
    detail: detailOf(tab, files.tabs.tabs, repositories),
    marks: [
      ...(inLibrary ? ["read-only library code"] : []),
      ...(deleted ? ["deleted"] : []),
    ],
    title: inLibrary ? path : `${repositoryOf(tab, repositories).path}/${path}`,
    lasting,
    deleted,
  };
}

/** Tells tabs of the same name apart by where their files are. */
function detailOf(
  tab: Tab,
  tabs: Tab[],
  repositories: Repository[],
): TabLook["detail"] {
  const name = fileName(tab.path);
  const others = tabs.filter(
    (other) => other !== tab && fileName(other.path) === name,
  );
  if (others.length === 0) return undefined;
  const whole = placeOf(tab, repositories);
  const places = others.map((other) => placeOf(other, repositories));
  return { whole, short: shortDetail(whole, places) };
}

/**
 * The tab's repository and folder, the repository by its path if another has
 * the same name. A library's folder can be outside the repository.
 */
function placeOf(tab: Tab, repositories: Repository[]): string {
  const repository = repositoryOf(tab, repositories);
  const named = repositories.filter((each) => each.name === repository.name);
  const start = named.length > 1 ? repository.path : repository.name;
  const path = pathFrom(repository, tab);
  const place = isLibraryFile({ path })
    ? `${start} ${path}`
    : `${start}/${path}`;
  return place.slice(0, -fileName(path).length - 1);
}

/** The path inside the repository; of a file outside it, the whole path. */
function pathFrom(repository: Repository, { path }: Tab): string {
  const inside = path.startsWith(`${repository.path}/`);
  return inside ? path.slice(repository.path.length + 1) : path;
}

/** A tab is closed when its repository is unlinked, so there is always one. */
function repositoryOf(tab: Tab, repositories: Repository[]): Repository {
  return repositories.find(({ id }) => id === tab.repository) as Repository;
}

export function SourcePage(props: {
  tab: Tab;
  files: OpenFiles;
  repositories: Repository[];
}) {
  const { tab, files, repositories } = props;
  const { contents, spots, read } = files;
  const answer = contents.get(tab.id);
  const page = useRef<HTMLDivElement>(null);
  const text = answer?.value?.kind === "text" ? answer.value.text : undefined;
  const isText = text !== undefined;
  useRestoreLostFocusAfter(isText, page);
  useRestoreLostFocusAfter(answer?.error !== undefined, page);
  const spot = () => spots.get(tab.id) ?? START;
  const leave = (moved: Partial<Spot>) =>
    spots.set(tab.id, { ...spot(), ...moved, text });

  return (
    <TabPage
      ref={page}
      trail={trailOf(tab, repositories)}
      aria-busy={answer === undefined}
      tabIndex={isText ? -1 : 0}
    >
      {answer?.error && (
        <div role="alert" className="unread">
          <p className="problem">{answer.error.message}</p>
          <button type="button" onClick={() => read(tab)}>
            Try again
          </button>
        </div>
      )}
      {answer?.value && (
        <SourceView
          content={answer.value}
          place={{ ...tab, ...spot() }}
          onCursor={(line, column) => leave({ line, column })}
          onScroll={(scrollTop) => leave({ scrollTop })}
        />
      )}
    </TabPage>
  );
}

function trailOf(tab: Tab, repositories: Repository[]): string[] {
  const repository = repositoryOf(tab, repositories);
  const path = pathFrom(repository, tab);
  return isLibraryFile({ path })
    ? path.slice(1).split("/")
    : [repository.name, ...path.split("/")];
}
