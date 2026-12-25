import { ArrowLeft, ArrowRight } from "lucide-react";
import { type RefObject, useRef } from "react";
import type { Place, Repository } from "../host/contract.ts";
import { Choices } from "./choices.tsx";
import { IconButton } from "./icon-button.tsx";
import type { Jumps } from "./jumps.ts";
import { useRestoreLostFocusAfter } from "./lost-focus.ts";
import type { OpenFiles } from "./open-files.ts";
import { Problem } from "./problem.tsx";
import type { KnownServers } from "./servers.tsx";
import { type SourceActions, SourceView } from "./source.tsx";
import {
  fileName,
  isLibraryFile,
  type OpenFile,
  labelOf,
  shortDetail,
  type Tab,
} from "./state/tabs.ts";
import { TabList, type TabLook, TabPage } from "./tabs.tsx";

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

/** The tab's repository and folder, which can be outside it for a library. */
function placeOf(file: OpenFile, repositories: Repository[]): string {
  const repository = repositoryOf(file, repositories);
  const start = labelOf(repository, repositories);
  const path = pathFrom(repository, file);
  const place = isLibraryFile({ path })
    ? `${start} ${path}`
    : `${start}/${path}`;
  return place.slice(0, -fileName(path).length - 1);
}

/** The path inside the repository; of a file outside it, the whole path. */
function pathFrom(repository: Repository, { path }: OpenFile): string {
  const inside = path.startsWith(`${repository.path}/`);
  return inside ? path.slice(repository.path.length + 1) : path;
}

/** A tab is closed when its repository is unlinked, so there is always one. */
function repositoryOf(file: OpenFile, repositories: Repository[]): Repository {
  return repositories.find(({ id }) => id === file.repository) as Repository;
}

interface SourcePageProps {
  tab: Tab;
  files: OpenFiles;
  repositories: Repository[];
  jumps: Jumps;
  onUsages: (name: string, place: Place) => void;
  /** For the focus: the open file's text, while there is one. */
  textRef: RefObject<HTMLElement | null>;
  servers: Pick<KnownServers, "isReadyFor" | "signatureOf">;
  onTrust: (repository: Repository) => void;
}

export function SourcePage(props: SourcePageProps) {
  const { tab, files, repositories, jumps, textRef } = props;
  const { contents, spotOf, read } = files;
  const answer = contents.get(tab.id);
  const page = useRef<HTMLDivElement>(null);
  const content = answer?.value;
  const isText = content?.kind === "text";
  useRestoreLostFocusAfter(isText, page);
  useRestoreLostFocusAfter(answer?.error !== undefined, page);
  useRestoreLostFocusAfter(jumps.outcome !== undefined, textRef, page);

  const keptText = isText && content.highlight ? content.text : undefined;
  const actions = actionsIn(tab, keptText, props);

  return (
    <TabPage
      ref={page}
      controls={<History files={files} jumps={jumps} />}
      trail={trailOf(tab, repositories)}
      remark={
        <MatchedByName
          installedCopy={spotOf(tab).installedCopy}
          goTo={jumps.goTo}
        />
      }
      aria-busy={answer === undefined}
      tabIndex={isText ? -1 : 0}
    >
      <Outcome
        jumps={jumps}
        repositories={repositories}
        onTrust={props.onTrust}
      />
      {answer?.error && (
        <div role="alert" className="unread">
          <p className="problem">{answer.error.message}</p>
          <button type="button" onClick={() => read(tab)}>
            Try again
          </button>
        </div>
      )}
      {content && (
        <SourceView
          key={tab.id}
          content={content}
          spot={spotOf(tab)}
          arrived={files.arrived}
          textRef={textRef}
          actions={actions}
        />
      )}
    </TabPage>
  );
}

/** What is done in the source, of the file that it is the source of. */
function actionsIn(
  { repository, path }: Tab,
  keptText: string | undefined,
  { files, jumps, servers, onUsages }: SourcePageProps,
): SourceActions {
  const { spotOf, setSpot } = files;
  const placeAt = ({ line, column }: Pick<Place, "line" | "column">) => ({
    repository,
    path,
    line,
    column,
  });
  const spot = () => spotOf({ repository, path });
  return {
    onCursor: (line, column) =>
      setSpot({ ...spot(), place: placeAt({ line, column }), text: keptText }),
    onScroll: (scrollTop) => setSpot({ ...spot(), scrollTop, text: keptText }),
    onMove: jumps.forget,
    onJump(name, corner) {
      if (!name) jumps.sayNoName("press F12 to go to its declaration.");
      else jumps.ask({ name: name.text, place: placeAt(name), corner });
    },
    onUsages(name) {
      if (name) onUsages(name.text, placeAt(name));
      else jumps.sayNoName("press Shift-F12 to find its usages.");
    },
    isServerReady: () => servers.isReadyFor({ repository, path }),
    signatureOf: (name) => servers.signatureOf(placeAt(name)),
  };
}

function History({ files, jumps }: { files: OpenFiles; jumps: Jumps }) {
  return (
    <>
      <IconButton
        label="Back"
        disabled={!files.canGoBack}
        onClick={jumps.goBack}
      >
        <ArrowLeft size={16} />
      </IconButton>
      <IconButton
        label="Forward"
        disabled={!files.canGoForward}
        onClick={jumps.goForward}
      >
        <ArrowRight size={16} />
      </IconButton>
    </>
  );
}

/** For a declaration that was looked for by name: it is a guess. */
function MatchedByName(props: {
  installedCopy: Place | null | undefined;
  goTo: Jumps["goTo"];
}) {
  const { installedCopy, goTo } = props;
  if (!installedCopy) return null;
  const copy = {
    place: installedCopy,
    matchedByName: false,
    installedCopy: null,
    problem: null,
  };
  return (
    <>
      <span className="warning">Matched by name</span>
      <button type="button" onClick={() => goTo(copy)}>
        Open the installed copy
      </button>
    </>
  );
}

/** What the newest jump has to say, over the source. */
function Outcome(props: {
  jumps: Jumps;
  repositories: Repository[];
  onTrust: (repository: Repository) => void;
}) {
  const { jumps, repositories, onTrust } = props;
  const { outcome, forget } = jumps;
  if (!outcome) return null;
  if ("choices" in outcome) {
    const { asked, choices } = outcome;
    return (
      <Choices
        label={`Declarations of ${asked.name}`}
        corner={asked.corner}
        found={choices}
        folderOf={(place) => placeOf(place, repositories)}
        onChoose={(chosen) => jumps.choose(asked, chosen)}
        onClose={forget}
      />
    );
  }
  const { message, untrusted } = outcome;
  const trust = untrusted && {
    label: `Trust ${untrusted.name}`,
    onClick() {
      onTrust(untrusted);
      forget();
    },
  };
  const close = { label: "Close", onClick: forget };
  return (
    <div className="notice">
      <Problem message={message} buttons={trust ? [trust, close] : [close]} />
    </div>
  );
}

function trailOf(tab: Tab, repositories: Repository[]): string[] {
  const repository = repositoryOf(tab, repositories);
  const path = pathFrom(repository, tab);
  return isLibraryFile({ path })
    ? path.slice(1).split("/")
    : [repository.name, ...path.split("/")];
}
