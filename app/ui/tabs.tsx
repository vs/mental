import { RiCloseLine } from "@remixicon/react";
import { type KeyboardEvent, type RefObject, useEffect, useRef } from "react";
import { flushSync } from "react-dom";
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

const START: Spot = { line: 0, column: 0, scrollTop: 0 };
const PANEL_ID = "open-file";

/** The open files: a tab for each, and the text of the one selected. */
export function OpenTabs(props: {
  files: OpenFiles;
  repositories: Repository[];
  focusAfterLast: RefObject<HTMLElement | null>;
}) {
  const { files, repositories, focusAfterLast } = props;
  const { tabs, selected } = files.tabs;
  const handle = useRef<HTMLDivElement>(null);
  const shown = tabs.find(({ id }) => id === selected);
  useEffect(() => {
    const whole = handle.current?.parentElement;
    if (selected) whole?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  if (!shown) return <p className="nothing-open">No file is open</p>;

  function close(tab: Tab) {
    flushSync(() => files.close(tab));
    (handle.current ?? focusAfterLast.current)?.focus();
  }

  return (
    <div className="open-files">
      <div role="tablist" aria-label="Open files" className="tabs">
        {tabs.map((tab) => (
          <TabHandle
            key={tab.id}
            handleRef={tab === shown ? handle : undefined}
            tab={tab}
            root={repositoryOf(tab, repositories).path}
            detail={detailOf(tab, tabs, repositories)}
            deleted={files.contents.get(tab.id)?.value?.kind === "deleted"}
            selected={tab === shown}
            onSelect={() => files.openTemporary(tab)}
            onKeep={() => files.openLasting(tab)}
            onClose={() => close(tab)}
          />
        ))}
      </div>
      <FilePanel key={shown.id} tab={shown} files={files} />
    </div>
  );
}

function TabHandle(props: {
  handleRef: RefObject<HTMLDivElement | null> | undefined;
  tab: Tab;
  /** The path of the tab's repository. */
  root: string;
  detail: Detail | undefined;
  deleted: boolean;
  selected: boolean;
  onSelect: () => void;
  onKeep: () => void;
  onClose: () => void;
}) {
  const { tab, root, detail, deleted, selected } = props;
  const { onSelect, onKeep, onClose } = props;
  const name = fileName(tab.path);
  const label = detail ? `${name} ${detail.whole}` : name;
  const inLibrary = isLibraryFile(tab);
  const marks = [
    ...(inLibrary ? ["read-only library code"] : []),
    ...(deleted ? ["deleted"] : []),
  ];

  function press(event: KeyboardEvent<HTMLElement>) {
    if (event.key === "Enter") onKeep();
    else if (event.key === "Delete") onClose();
    else focusTabAfter(event);
  }

  return (
    <div role="presentation" className={selected ? "tab selected" : "tab"}>
      <div
        ref={props.handleRef}
        role="tab"
        id={selected ? `${PANEL_ID}-tab` : undefined}
        aria-selected={selected}
        aria-controls={selected ? PANEL_ID : undefined}
        tabIndex={selected ? 0 : -1}
        className={tab.lasting ? undefined : "temporary"}
        aria-label={[label, ...marks].join(" ")}
        title={inLibrary ? tab.path : `${root}/${tab.path}`}
        onFocus={onSelect}
        onClick={onSelect}
        onDoubleClick={onKeep}
        onKeyDown={press}
      >
        <span className={deleted ? "deleted" : undefined}>{name}</span>
        {detail && <span className="tab-detail"> {detail.short}</span>}
        {marks.map((mark) => (
          <span key={mark} className="tab-detail">
            {` ${mark}`}
          </span>
        ))}
      </div>
      <button
        type="button"
        className="tab-close"
        tabIndex={-1}
        aria-label={`Close ${label}`}
        onClick={onClose}
      >
        <RiCloseLine size={14} aria-hidden />
      </button>
    </div>
  );
}

function focusTabAfter(event: KeyboardEvent<HTMLElement>): void {
  const list = event.currentTarget.closest("[role=tablist]") as HTMLElement;
  const tabs = [...list.querySelectorAll<HTMLElement>("[role=tab]")];
  const from = tabs.indexOf(event.currentTarget);
  const target = {
    ArrowLeft: tabs.at(from - 1),
    ArrowRight: tabs[(from + 1) % tabs.length],
    Home: tabs[0],
    End: tabs.at(-1),
  }[event.key];
  if (!target) return;
  event.preventDefault();
  target.focus();
}

interface Detail {
  whole: string;
  short: string;
}

/** Tells tabs of the same name apart by where their files are. */
function detailOf(
  tab: Tab,
  tabs: Tab[],
  repositories: Repository[],
): Detail | undefined {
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
  const inside = tab.path.startsWith(`${repository.path}/`);
  const path = inside ? tab.path.slice(repository.path.length + 1) : tab.path;
  const place = isLibraryFile({ path })
    ? `${start} ${path}`
    : `${start}/${path}`;
  return place.slice(0, -fileName(path).length - 1);
}

/** A tab is closed when its repository is unlinked, so there is always one. */
function repositoryOf(tab: Tab, repositories: Repository[]): Repository {
  return repositories.find(({ id }) => id === tab.repository) as Repository;
}

function FilePanel({ tab, files }: { tab: Tab; files: OpenFiles }) {
  const { contents, spots, read } = files;
  const answer = contents.get(tab.id);
  const panel = useRef<HTMLDivElement>(null);
  const text = answer?.value?.kind === "text" ? answer.value.text : undefined;
  const isText = text !== undefined;
  useRestoreLostFocusAfter(isText, panel);
  useRestoreLostFocusAfter(answer?.error !== undefined, panel);
  const spot = () => spots.get(tab.id) ?? START;
  const leave = (moved: Partial<Spot>) =>
    spots.set(tab.id, { ...spot(), ...moved, text });

  return (
    <div
      ref={panel}
      role="tabpanel"
      id={PANEL_ID}
      aria-labelledby={`${PANEL_ID}-tab`}
      aria-busy={answer === undefined}
      tabIndex={isText ? -1 : 0}
      className="file-panel"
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
    </div>
  );
}
