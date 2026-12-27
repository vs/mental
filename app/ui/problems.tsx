import {
  type RefObject,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type {
  Build,
  BuildEnd,
  BuildProblem,
  Place,
  Repository,
} from "../host/contract.ts";
import { shownName } from "../host/raw-name.ts";
import { type BuildState, problemsOf } from "./build.tsx";
import { useRestoreLostFocusAfter } from "./lost-focus.ts";
import { Problem } from "./problem.tsx";
import { type PlacedRow, RowList, reachRow } from "./row-list.tsx";
import { SidePanel, type SidePanelProps } from "./side-panel.tsx";
import { afterKey } from "./state/after-key.ts";
import { fileName } from "./state/tabs.ts";

/** From the top of a row to the top of the next. */
const ROW_PITCH = 68;

/** More than two lines of the widest panel hold. */
const MOST_IN_ROW = 200;

/** How a repository's build is getting on, and what it found at its end. */
export function ProblemsPanel(
  props: SidePanelProps & {
    repository: Repository;
    state: BuildState;
    /** Whether it has the focus from the start. */
    takesFocus: boolean;
    onOpen: (place: Place) => void;
  },
) {
  const { repository, state, takesFocus, onOpen, ...panel } = props;
  const { build, isBusy, refusal } = state;
  const { body, list } = useFocusInside(takesFocus, !isBusy);
  return (
    <SidePanel title={`Model of ${repository.name}`} {...panel}>
      <div ref={body} tabIndex={-1} className="build">
        {refusal && (
          <div className="side-said">
            <Problem message={refusal.message} />
          </div>
        )}
        {isBusy && <Running build={build} />}
        {!isBusy && build?.end && (
          <Ended
            key={build.startedAt}
            end={build.end}
            list={list}
            onOpen={(place) => onOpen({ repository: repository.id, ...place })}
          />
        )}
      </div>
    </SidePanel>
  );
}

/** Keeps the focus in the panel once it is there, on the list if it can. */
function useFocusInside(takesFocus: boolean, isOver: boolean) {
  const body = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const focus = () => (list.current ?? body.current)?.focus();
  const focusFirst = useEffectEvent(() => takesFocus && focus());
  useLayoutEffect(() => {
    focusFirst();
  }, []);
  const followEnd = useEffectEvent(() => {
    if (document.activeElement === body.current) focus();
  });
  useEffect(() => {
    if (isOver) followEnd();
  }, [isOver]);
  useRestoreLostFocusAfter(isOver, body);
  return { body, list };
}

function Running({ build }: { build: Build | undefined }) {
  // The build before it is still there until this one has started.
  if (!build || build.end) {
    return <p className="side-said">Starting the build…</p>;
  }
  return (
    <p className="side-said">
      Building the model for <RunningTime since={build.startedAt} />. The
      problems it finds are shown once it ends.
    </p>
  );
}

/** A timer isn't read out as it goes on. */
function RunningTime({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const ticking = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(ticking);
  }, []);
  return <span role="timer">{spelled(now - since)}</span>;
}

/** The clock can have been set back since the start. */
function spelled(milliseconds: number): string {
  const seconds = Math.max(Math.floor(milliseconds / 1_000), 0);
  const minutes = Math.floor(seconds / 60);
  if (minutes === 0) return `${seconds} s`;
  if (minutes < 60) return `${minutes} min ${seconds % 60} s`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

type PlaceInside = NonNullable<BuildProblem["place"]>;

function Ended(props: {
  end: BuildEnd;
  list: RefObject<HTMLDivElement | null>;
  onOpen: (place: PlaceInside) => void;
}) {
  const { end, ...rest } = props;
  if (end.kind === "failed") {
    return (
      <div className="side-said">
        <Problem message={end.message} command={end.command} />
      </div>
    );
  }
  if (end.kind === "canceled") {
    return (
      <div className="side-said">
        <h3>Canceled</h3>
      </div>
    );
  }
  const { problems, hasModel, code, whyUnplaced } = end;
  const count = problemsOf(end);
  return (
    <>
      <div className="side-said">
        <h3>{code === 1 ? "Errors in the project" : count}</h3>
        {code === 1 && <p>{count}.</p>}
        {!hasModel && <p>There is no model.</p>}
        {whyUnplaced && <p>{whyUnplaced}</p>}
      </div>
      {problems.length > 0 && <ProblemList problems={problems} {...rest} />}
    </>
  );
}

/** Only the rows in sight are drawn; the active one is shown whole below. */
function ProblemList(props: {
  problems: BuildProblem[];
  list: RefObject<HTMLDivElement | null>;
  onOpen: (place: PlaceInside) => void;
}) {
  const { problems, list, onOpen } = props;
  const [active, setActive] = useState(0);
  const chosen = problems[active] as BuildProblem;
  const reach = (index: number) => reachRow(list, () => setActive(index));

  function open(index: number) {
    reach(index);
    const { place } = problems[index] as BuildProblem;
    if (place) onOpen(place);
  }

  return (
    <>
      <div className="side-rows scrolls-rows">
        <RowList
          list={list}
          label="Problems"
          count={problems.length}
          pitch={ROW_PITCH}
          active={active}
          rowAfterKey={(key, page) =>
            afterKey(problems.length, active, key, page)
          }
          onReach={reach}
          onOpen={open}
          drawRow={(index, placed) => (
            <Row
              key={index}
              problem={problems[index] as BuildProblem}
              placed={placed}
              isActive={index === active}
              position={index + 1}
              count={problems.length}
            />
          )}
        />
      </div>
      <section
        key={active}
        aria-label="The chosen problem"
        className="chosen-problem"
      >
        <p>{chosen.message}</p>
        {!chosen.place && (
          <p>
            <small>mentalc names no place for it.</small>
          </p>
        )}
      </section>
    </>
  );
}

function Row(props: {
  problem: BuildProblem;
  placed: PlacedRow;
  isActive: boolean;
  position: number;
  count: number;
}) {
  const { problem, placed, isActive, position, count } = props;
  const { code, message, place } = problem;
  return (
    <div
      {...placed}
      role="option"
      aria-posinset={position}
      aria-setsize={count}
      aria-selected={isActive}
      tabIndex={-1}
      className={isActive ? "problem-row active" : "problem-row"}
    >
      <code>{code}</code>
      <small title={place ? shownName(place.path) : undefined}>
        {place ? `${fileName(place.path)}:${place.line + 1}` : "no place"}
      </small>
      <span className="problem-text">{message.slice(0, MOST_IN_ROW)}</span>
    </div>
  );
}
