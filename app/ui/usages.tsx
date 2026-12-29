import {
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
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
import { shownName } from "../host/raw-name.ts";
import { brokenOff } from "./answers.ts";
import { Problem, RepositoryProblems } from "./problem.tsx";
import { type PlacedRow, RowList, reachRow } from "./row-list.tsx";
import { useKeptPlace } from "./rows-in-sight.ts";
import { SidePanel, type SidePanelProps } from "./side-panel.tsx";
import { fileName, type Labels, labelsOf } from "./state/tabs.ts";
import {
  mergeUsages,
  type UsageRow,
  usageAfterKey,
  usageRows,
} from "./state/usages.ts";
import { counted, listed } from "./wording.ts";

/** From the top of a row to the top of the next. */
const ROW_PITCH = 25;

interface Asked {
  search: string;
  workspace: string | undefined;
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
      ask({ workspace: workspace?.id, name, place }),
    again: ask,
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

export function UsagesPanel(
  props: SidePanelProps & {
    asked: Asked;
    heard: Heard;
    repositories: Repository[];
    onOpen: (place: Place) => void;
    onAgain: () => void;
  },
) {
  const { asked, heard, repositories, onOpen, onAgain, ...panel } = props;
  const title = `Usages of ${asked.name}`;
  const labels = useMemo(() => labelsOf(repositories), [repositories]);
  const paths = useMemo(
    () => new Map(repositories.map(({ id, path }) => [id, path])),
    [repositories],
  );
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
      <div className="side-said">
        <p role="status">
          {said.isFinding && `Looking for where ${asked.name} is declared…`}
          {said.names.length > 0 && `Still searching ${listed(said.names)}…`}
          {said.isOver && totalOf(count, groups.length)}
        </p>
        <Said {...said} labels={labels} onAgain={onAgain} />
      </div>
      <div className="side-rows scrolls-rows">
        <UsageList
          label={title}
          isBusy={said.isBusy}
          rows={rows}
          count={count}
          labels={labels}
          paths={paths}
          onOpen={onOpen}
        />
      </div>
      <p className="side-note">
        Usages inside libraries aren't searched.
        {said.omitsUses &&
          " Some uses of a parameter in other repositories can be missing."}
      </p>
    </SidePanel>
  );
}

/** How a search is getting on, in the repositories that are still in the workspace. */
function saidOf({ reply, ...heard }: Heard, labels: Labels) {
  const isAdded = ({ repository }: { repository: string }) =>
    labels.has(repository);
  const finished = heard.finished.filter(isAdded);
  const { searching, problems, omitsUses } = reply?.ok
    ? reply.value
    : { searching: [], problems: [], omitsUses: false };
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
    omitsUses,
    refusal,
    isBusy,
    isFinding: !reply,
    isOver: !isBusy && !refusal,
    problems: [...problems.filter(isAdded), ...failed],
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
      <RepositoryProblems problems={problems} labels={labels} />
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

/** The usage that was reached, or the first: none (-1) while there is none. */
function useActiveRow(list: RefObject<HTMLElement | null>, rows: UsageRow[]) {
  const [reached, setReached] = useState<string>();
  const indexes = useMemo(
    () => new Map(rows.map(({ key }, index) => [key, index])),
    [rows],
  );
  const firstUsage = rows.findIndex(({ kind }) => kind === "usage");
  const active = indexes.get(reached ?? "") ?? firstUsage;
  useKeptPlace(list, ROW_PITCH, { rows, indexes, active });

  const reach = (index: number) =>
    reachRow(list, () => setReached(rows[index]?.key));

  return { active, reach };
}

/** Where each repository is, by its id. */
type RepositoryPaths = ReadonlyMap<string, string>;

/** It has the focus from the start. */
function UsageList(props: {
  label: string;
  isBusy: boolean;
  rows: UsageRow[];
  /** Of all usages. */
  count: number;
  labels: Labels;
  paths: RepositoryPaths;
  onOpen: (place: Place) => void;
}) {
  const { label, isBusy, rows, onOpen, ...rest } = props;
  const list = useRef<HTMLDivElement>(null);
  const { active, reach } = useActiveRow(list, rows);
  useLayoutEffect(() => list.current?.focus(), []);

  function open(index: number) {
    const row = rows[index];
    if (row?.kind !== "usage") return;
    reach(index);
    onOpen(row.usage.place);
  }

  return (
    <RowList
      list={list}
      label={label}
      isBusy={isBusy}
      count={rows.length}
      pitch={ROW_PITCH}
      active={active}
      rowAfterKey={(key, page) => usageAfterKey(rows, active, key, page)}
      onReach={reach}
      onOpen={open}
      drawRow={(index, placed) => {
        const row = rows[index] as UsageRow;
        const isActive = index === active;
        return (
          <Row
            key={row.key}
            row={row}
            placed={placed}
            isActive={isActive}
            {...rest}
          />
        );
      }}
    />
  );
}

function Row(props: {
  row: UsageRow;
  placed: PlacedRow;
  isActive: boolean;
  /** Of all usages. */
  count: number;
  labels: Labels;
  paths: RepositoryPaths;
}) {
  const { row, placed, isActive, count, labels, paths } = props;
  if (row.kind !== "usage") {
    return (
      <div
        {...placed}
        role="presentation"
        className={`usage-heading ${row.kind}`}
      >
        <Heading row={row} labels={labels} paths={paths} />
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
      <UsageLine usage={row.usage} match={row.match} />
    </div>
  );
}

function spoken({ line, place, match }: Usage, labels: Labels): string {
  const at = `${fileName(place.path)} line ${place.line + 1}`;
  return [
    line,
    at,
    labels.get(place.repository),
    ...(match === "exact" ? [] : [marks[match].toLowerCase()]),
  ].join(", ");
}

function Heading(props: {
  row: Exclude<UsageRow, { kind: "usage" }>;
  labels: Labels;
  paths: RepositoryPaths;
}) {
  const { row, labels, paths } = props;
  if (row.kind === "repository") {
    return (
      <>
        <b title={paths.get(row.repository)}>{labels.get(row.repository)}</b>
        <small>{row.count.toLocaleString("en")}</small>
      </>
    );
  }
  return (
    <>
      <span title={shownName(row.path)}>{shownName(row.path)}</span>
      <Mark match={row.match} />
    </>
  );
}

const marks = {
  copy: "Through an installed copy",
  name: "Matched by name",
};

const Mark = ({ match }: Pick<Usage, "match">) =>
  match !== "exact" && <small className="warning">{marks[match]}</small>;

function UsageLine({ usage, match }: { usage: Usage } & Pick<Usage, "match">) {
  const { line, name, place } = usage;
  return (
    <>
      <small>{(place.line + 1).toLocaleString("en")}</small>
      <code title={line}>
        {line.slice(0, name.from)}
        <mark>{line.slice(name.from, name.to)}</mark>
        {line.slice(name.to)}
      </code>
      <Mark match={match} />
    </>
  );
}
