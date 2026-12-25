import { X } from "lucide-react";
import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import type {
  Host,
  Payload,
  Place,
  Reply,
  Repository,
  Result,
  Usage,
  Workspace,
} from "../host/contract.ts";
import { brokenOff } from "./answers.ts";
import { IconButton } from "./icon-button.tsx";
import { useRestoreLostFocusAfter } from "./lost-focus.ts";
import { Problem } from "./problem.tsx";
import {
  isShortcut,
  revealActive,
  rowsToDraw,
  useRowsInSight,
} from "./rows-in-sight.ts";
import { fileName, labelOf } from "./state/tabs.ts";
import {
  mergeUsages,
  type UsageRow,
  usageAfterKey,
  usageRows,
} from "./state/usages.ts";

/** From the top of a row to the top of the next. */
const ROW_PITCH = 25;
const MOST_NAMED = 3;

interface Asked {
  search: string;
  workspace: string;
  name: string;
  place: Place;
}

/** What the desktop part told of a search so far. */
interface Heard {
  search: string | undefined;
  reply?: Reply<Result<"usages.find">>;
  found: Usage[];
  finished: Payload<"usages.finished">[];
}

/** The newest search for usages, until it is closed. */
export function useUsages(host: Host, workspace: Workspace | undefined) {
  const [asked, setAsked] = useState<Asked>();
  if (asked && asked.workspace !== workspace?.id) setAsked(undefined);
  const heard = useHeard(host, asked);
  const ask = (wanted: Omit<Asked, "search">) =>
    setAsked({ ...wanted, search: crypto.randomUUID() });
  return {
    asked,
    heard,
    find: (name: string, place: Place) =>
      ask({ workspace: workspace?.id as string, name, place }),
    again: () => ask(asked as Asked),
    close: () => setAsked(undefined),
  };
}

function useHeard(host: Host, asked: Asked | undefined): Heard {
  const nothing = { search: asked?.search, found: [], finished: [] };
  const [heard, setHeard] = useState<Heard>(nothing);
  useEffect(() => {
    if (!asked) return;
    const { search, place } = asked;
    let isOver = false;
    const hear = (add: (held: Heard) => Partial<Heard>) =>
      setHeard((last) => {
        const held =
          last.search === search ? last : { search, found: [], finished: [] };
        return { ...held, ...add(held) };
      });
    const stops = [
      host.on("usages.found", (told) => {
        if (told.search !== search) return;
        hear(({ found }) => ({ found: [...found, ...told.usages] }));
      }),
      host.on("usages.finished", (told) => {
        if (told.search !== search) return;
        hear(({ finished }) => ({ finished: [...finished, told] }));
      }),
    ];
    host
      .request("usages.find", { search, place })
      .catch(brokenOff)
      .then((reply) => isOver || hear(() => ({ reply })));
    return () => {
      isOver = true;
      for (const stop of stops) stop();
      host.request("usages.cancel", { search }).catch(brokenOff);
    };
  }, [host, asked]);
  return heard.search === asked?.search ? heard : nothing;
}

/** The place at the right for what isn't a tab's: closed until it is needed. */
function SidePanel(props: {
  title: string;
  onClose: () => void;
  focusAfterwards: RefObject<HTMLElement | null>[];
  children: ReactNode;
}) {
  const { title, onClose, focusAfterwards, children } = props;
  const id = useId();
  useRestoreLostFocusAfter(true, ...focusAfterwards);
  return (
    <aside
      className="side-panel"
      aria-labelledby={id}
      onKeyDown={(event) => event.key === "Escape" && onClose()}
    >
      <header>
        <h2 id={id}>{title}</h2>
        <IconButton label="Close" onClick={onClose}>
          <X size={16} />
        </IconButton>
      </header>
      {children}
    </aside>
  );
}

export function UsagesPanel(props: {
  asked: Asked;
  heard: Heard;
  repositories: Repository[];
  onOpen: (place: Place) => void;
  onAgain: () => void;
  onClose: () => void;
  /** What takes the focus when the panel closes with it. */
  focusAfterwards: RefObject<HTMLElement | null>[];
}) {
  const { asked, heard, repositories, onOpen, onAgain, ...panel } = props;
  const title = `Usages of ${asked.name}`;
  const labels = useMemo(() => labelsOf(repositories), [repositories]);
  const { found } = heard;
  const groups = useMemo(
    () => mergeUsages(found).filter(({ repository }) => labels.has(repository)),
    [found, labels],
  );
  const rows = useMemo(() => usageRows(groups), [groups]);
  const count = rows.filter(({ kind }) => kind === "usage").length;
  const said = saidOf(heard, labels);

  return (
    <SidePanel title={title} {...panel}>
      <div className="usages-said">
        <p role="status">
          {said.isFinding && `Looking for where ${asked.name} is declared…`}
          {said.names.length > 0 && `Still searching ${listed(said.names)}…`}
          {said.isOver && totalOf(count, groups.length)}
        </p>
        <Said {...said} labels={labels} onAgain={onAgain} />
      </div>
      <div className="usages scrolls-rows">
        <UsageList
          label={title}
          isBusy={said.isBusy}
          rows={rows}
          count={count}
          labels={labels}
          onOpen={onOpen}
        />
      </div>
      <p className="usages-note">
        Usages inside libraries aren't searched.
        {said.omitsKeywords &&
          " Uses of a parameter by keyword in other repositories aren't listed."}
      </p>
    </SidePanel>
  );
}

/** What each repository is called, by its id. */
type Labels = ReadonlyMap<string, string>;

const labelsOf = (repositories: Repository[]): Labels =>
  new Map(repositories.map((each) => [each.id, labelOf(each, repositories)]));

/** How a search is getting on, in the repositories that are still linked. */
function saidOf({ reply, finished }: Heard, labels: Labels) {
  const { searching, problems, omitsKeywords } = reply?.ok
    ? reply.value
    : { searching: [], problems: [], omitsKeywords: false };
  const ended = new Set(finished.map(({ repository }) => repository));
  const names = searching
    .filter((id) => !ended.has(id))
    .flatMap((id) => labels.get(id) ?? []);
  const failed = finished.flatMap(({ repository, problem }) =>
    problem ? [{ repository, ...problem }] : [],
  );
  const refusal = reply?.ok === false ? reply.error : undefined;
  const isBusy = !reply || names.length > 0;
  return {
    names,
    omitsKeywords,
    refusal,
    isBusy,
    isFinding: !reply,
    isOver: !isBusy && !refusal,
    problems: [...problems, ...failed].filter(({ repository }) =>
      labels.has(repository),
    ),
    omitted: finished.reduce((sum, each) => sum + each.omitted, 0),
  };
}

function Said({
  refusal,
  problems,
  omitted,
  isBusy,
  labels,
  onAgain,
}: Pick<
  ReturnType<typeof saidOf>,
  "refusal" | "problems" | "omitted" | "isBusy"
> & {
  labels: Labels;
  onAgain: () => void;
}) {
  return (
    <>
      {refusal && <Problem message={refusal.message} />}
      {problems.map(({ repository, message, command }) => (
        <article
          key={`${repository} ${message}`}
          aria-label={labels.get(repository)}
        >
          <h3>{labels.get(repository)}</h3>
          <Problem message={message} command={command} />
        </article>
      ))}
      {omitted > 0 && (
        <p>
          The list is full: {omitted.toLocaleString("en")} more usages aren't in
          it.
        </p>
      )}
      {!isBusy && (refusal || problems.length > 0) && (
        <button type="button" onClick={onAgain}>
          Search again
        </button>
      )}
    </>
  );
}

function totalOf(usages: number, repositories: number): string {
  if (usages === 0) return "No usages found.";
  return `${counted(usages, "usage", "usages")} in ${counted(repositories, "repository", "repositories")}.`;
}

function listed(names: string[]): string {
  const more = names.length - MOST_NAMED;
  const parts =
    more > 0 ? [...names.slice(0, MOST_NAMED), `${more} more`] : names;
  return new Intl.ListFormat("en-GB").format(parts);
}

const counted = (count: number, one: string, more: string) =>
  `${count.toLocaleString("en")} ${count === 1 ? one : more}`;

/** The usage that was reached, or the first: none (-1) while there is none. */
function useActiveRow(list: RefObject<HTMLElement | null>, rows: UsageRow[]) {
  const [reached, setReached] = useState<string>();
  const indexes = useMemo(
    () => new Map(rows.map(({ key }, index) => [key, index])),
    [rows],
  );
  const firstUsage = rows.findIndex(({ kind }) => kind === "usage");
  const active = indexes.get(reached ?? "") ?? firstUsage;
  useKeptPlace(list, rows, indexes, active);

  function reach(index: number) {
    flushSync(() => setReached(rows[index]?.key));
    revealActive(list);
  }

  return { active, reach };
}

/** Only the rows in sight are drawn. It has the focus from the start. */
function UsageList(props: {
  label: string;
  isBusy: boolean;
  rows: UsageRow[];
  count: number;
  labels: Labels;
  onOpen: (place: Place) => void;
}) {
  const { label, isBusy, onOpen, ...drawn } = props;
  const { rows } = drawn;
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const { active, reach } = useActiveRow(list, rows);
  useLayoutEffect(() => list.current?.focus(), []);

  function open(index: number) {
    const row = rows[index];
    if (row?.kind !== "usage") return;
    reach(index);
    onOpen(row.usage.place);
  }

  function move(event: KeyboardEvent<HTMLElement>) {
    if (isShortcut(event)) return;
    if (event.key === "Enter") open(active);
    const { clientHeight } = scrollerOf(event.currentTarget);
    const page = Math.floor(clientHeight / ROW_PITCH) - 1;
    const next = usageAfterKey(rows, active, event.key, page);
    if (next === undefined) return;
    event.preventDefault();
    reach(next);
  }

  return (
    <div
      ref={list}
      role="listbox"
      aria-label={label}
      aria-busy={isBusy}
      aria-activedescendant={active < 0 ? undefined : `${id}-${active}`}
      tabIndex={0}
      className="usage-list"
      style={{ height: rows.length * ROW_PITCH }}
      onKeyDown={move}
      onMouseDown={(event) => {
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
      }}
      onClick={(event: MouseEvent) => {
        const row = (event.target as Element).closest<HTMLElement>(
          "[data-row]",
        );
        open(Number(row?.dataset.row));
      }}
    >
      {active >= 0 && (
        <DrawnRows list={list} active={active} id={id} {...drawn} />
      )}
    </div>
  );
}

function DrawnRows(props: {
  list: RefObject<HTMLElement | null>;
  rows: UsageRow[];
  active: number;
  id: string;
  count: number;
  labels: Labels;
}) {
  const { list, rows, active, id, ...row } = props;
  const inSight = useRowsInSight(list, ROW_PITCH);
  return rowsToDraw(rows.length, inSight, active).map((index) => {
    const drawn = rows[index] as UsageRow;
    return (
      <Row
        key={drawn.key}
        row={drawn}
        index={index}
        id={`${id}-${index}`}
        isActive={index === active}
        {...row}
      />
    );
  });
}

function Row(props: {
  row: UsageRow;
  index: number;
  id: string;
  isActive: boolean;
  /** Of all usages. */
  count: number;
  labels: Labels;
}) {
  const { row, index, id, isActive, count, labels } = props;
  const placed = {
    id,
    "data-row": index,
    style: { top: index * ROW_PITCH, height: ROW_PITCH },
  };
  if (row.kind !== "usage") {
    return (
      <div
        {...placed}
        role="presentation"
        className={`usage-heading ${row.kind}`}
      >
        <Heading row={row} labels={labels} />
      </div>
    );
  }
  return (
    <div
      {...placed}
      role="option"
      aria-label={spoken(row.usage, labels)}
      aria-posinset={row.position}
      aria-setsize={count}
      aria-selected={isActive}
      tabIndex={-1}
      className={isActive ? "usage active" : "usage"}
    >
      <UsageLine usage={row.usage} isMarked={row.isMarked} />
    </div>
  );
}

const scrollerOf = (list: HTMLElement) =>
  list.closest(".scrolls-rows") as HTMLElement;

/**
 * Rows that come in above it don't move the active row, if it is in sight, or
 * else the first row that is.
 */
function useKeptPlace(
  list: RefObject<HTMLElement | null>,
  rows: UsageRow[],
  indexes: ReadonlyMap<string, number>,
  active: number,
): void {
  const before = useRef(rows);
  useLayoutEffect(() => {
    const scroller = scrollerOf(list.current as HTMLElement);
    const held = before.current;
    before.current = rows;
    const first = Math.floor(scroller.scrollTop / ROW_PITCH);
    const end = (scroller.scrollTop + scroller.clientHeight) / ROW_PITCH;
    const activeKey = rows[active]?.key;
    const wasActive = held.findIndex(({ key }) => key === activeKey);
    const isActiveInSight = wasActive >= first && wasActive < end;
    const watched = isActiveInSight ? wasActive : first;
    const now = indexes.get(held[watched]?.key ?? "");
    if (now !== undefined) {
      scroller.scrollTop += (now - watched) * ROW_PITCH;
    }
  }, [list, rows, indexes, active]);
}

function spoken({ line, place, matchedByName }: Usage, labels: Labels): string {
  const at = `${fileName(place.path)} line ${place.line + 1}`;
  return [
    line,
    at,
    labels.get(place.repository),
    ...(matchedByName ? ["matched by name"] : []),
  ].join(", ");
}

function Heading(props: {
  row: Exclude<UsageRow, { kind: "usage" }>;
  labels: Labels;
}) {
  const { row, labels } = props;
  if (row.kind === "repository") {
    return (
      <>
        <b title={labels.get(row.repository)}>{labels.get(row.repository)}</b>
        <small>{row.count.toLocaleString("en")}</small>
      </>
    );
  }
  return (
    <>
      <span title={row.path}>{row.path}</span>
      {row.isByName && <ByName />}
    </>
  );
}

const ByName = () => <small className="warning">Matched by name</small>;

function UsageLine({ usage, isMarked }: { usage: Usage; isMarked: boolean }) {
  const { line, name, place } = usage;
  return (
    <>
      <small>{(place.line + 1).toLocaleString("en")}</small>
      <code title={line}>
        {line.slice(0, name.from)}
        <mark>{line.slice(name.from, name.to)}</mark>
        {line.slice(name.to)}
      </code>
      {isMarked && <ByName />}
    </>
  );
}
