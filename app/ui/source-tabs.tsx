import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  CodeXml,
  TextSearch,
} from "lucide-react";
import { type Ref, type RefObject, useRef } from "react";
import type { OpenFile, Place, Repository } from "../host/contract.ts";
import { shownName } from "../host/raw-name.ts";
import { Choices } from "./choices.tsx";
import { CommandButton, TextCommandButton } from "./command-button.tsx";
import type { Reader } from "./commands.ts";
import { FileView } from "./file-view.tsx";
import { declarationsOf, type Jumps } from "./jumps.ts";
import { useRestoreLostFocusAfter } from "./lost-focus.ts";
import type { OpenFiles } from "./open-files.ts";
import { Problem } from "./problem.tsx";
import type { KnownServers } from "./servers.tsx";
import type { SourceActions } from "./source.tsx";
import type { Spot } from "./state/history.ts";
import { isMarkdown } from "./state/markdown.ts";
import {
  fileName,
  isLibraryFile,
  shortDetail,
  type Tab,
} from "./state/tabs.ts";
import { movedTo } from "./state/text-change.ts";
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
    title: shownName(wholePath(tab, repositories)),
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
 * The file's repository and folder, which can be outside it for a library. The
 * whole folder where that reads like a place in another repository.
 */
function placeOf(file: OpenFile, repositories: Repository[]): string {
  const repository = repositoryOf(file, repositories);
  const { name } = repository;
  const path = pathFrom(repository, file);
  const place = isLibraryFile({ path }) ? `${name} ${path}` : `${name}/${path}`;
  const isAmbiguous = repositories.some(
    (other) =>
      other.name.length > name.length && place.startsWith(`${other.name}/`),
  );
  const told = isAmbiguous ? wholePath(file, repositories) : place;
  return shownName(told.slice(0, told.lastIndexOf("/")));
}

function wholePath(file: OpenFile, repositories: Repository[]): string {
  const { path } = file;
  if (isLibraryFile(file)) return path;
  return `${repositoryOf(file, repositories).path}/${path}`;
}

/** The path inside the repository; of a file outside it, the whole path. */
function pathFrom(repository: Repository, { path }: OpenFile): string {
  const inside = path.startsWith(`${repository.path}/`);
  return inside ? path.slice(repository.path.length + 1) : path;
}

/** A tab is closed when its repository is removed, so there is always one. */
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
  readerRef: Ref<Reader>;
  servers: Pick<KnownServers, "host" | "isReadyFor" | "signatureOf">;
  /** Returns nothing if it couldn't ask now. */
  onTrust: (repository: Repository) => Promise<unknown> | undefined;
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

  const keptContent = isText && content.highlight ? content : undefined;
  const actions = actionsIn(tab, keptContent, props);

  return (
    <TabPage
      ref={page}
      controls={controlsOf(isText ? spotOf(tab) : undefined)}
      trail={trailOf(tab, repositories)}
      remark={spotOf(tab).installedCopy && <ThroughCopy />}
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
        <FileView
          key={tab.id}
          host={props.servers.host}
          content={content}
          spotNow={() => spotOf(tab)}
          arrived={files.arrived}
          textRef={textRef}
          readerRef={props.readerRef}
          actions={actions}
          onPageSpot={files.setSpot}
          links={{
            repositories,
            onFollow: jumps.followLink,
            onGoTo: jumps.goTo,
            onProblem: jumps.say,
          }}
        />
      )}
    </TabPage>
  );
}

/** What is done in the source, of the file that it is the source of. */
function actionsIn(
  { repository, path }: Tab,
  keptContent: Spot["content"],
  { files, jumps, servers, onUsages }: SourcePageProps,
): SourceActions {
  const { spotOf, setSpot } = files;
  const { declarationOf, onOutdated } = declarationsOf(servers.host);
  const placeAt = ({ line, column }: Pick<Place, "line" | "column">) => ({
    repository,
    path,
    line,
    column,
  });
  function spot(): Spot {
    const last = spotOf({ repository, path });
    if (keptContent) return movedTo(last, keptContent);
    return { ...last, content: undefined };
  }
  return {
    onCursor: (head, anchor) =>
      setSpot({ ...spot(), place: placeAt(head), anchor }),
    onScroll: (scrollTop, topLine = spot().topLine) =>
      setSpot({ ...spot(), scrollTop, topLine }),
    onMove: jumps.forget,
    onJump(name, corner, found) {
      if (!name) jumps.sayNoName("press F12 to go to its declaration.");
      else jumps.ask({ name: name.text, place: placeAt(name), corner, found });
    },
    onUsages(name) {
      if (name) onUsages(name.text, placeAt(name));
      else jumps.sayNoName("press Shift-F12 to find its usages.");
    },
    isServerReady: () => servers.isReadyFor({ repository, path }),
    signatureOf: (name) => servers.signatureOf(placeAt(name)),
    declarationOf: (name) => declarationOf(placeAt(name)),
    onOutdated,
  };
}

/** `text` is where the user is in the open file, if that is a text. */
const controlsOf = (text: Spot | undefined) => (
  <>
    <CommandButton id="history.back">
      <ArrowLeft size={16} />
    </CommandButton>
    <CommandButton id="history.forward">
      <ArrowRight size={16} />
    </CommandButton>
    <CommandButton id="source.usages">
      <TextSearch size={16} />
    </CommandButton>
    {text && isMarkdown(text.place.path) && (
      <CommandButton
        id="view.switch"
        label={text.view === "page" ? "Show source" : "Show page"}
      >
        {text.view === "page" ? <CodeXml size={16} /> : <BookOpen size={16} />}
      </CommandButton>
    )}
  </>
);

/** For a declaration that was found in a copy installed from its repository. */
function ThroughCopy() {
  return (
    <>
      <span className="warning">Through an installed copy</span>
      <TextCommandButton id="source.installed-copy" />
    </>
  );
}

/** What the newest jump has to say, over the source. */
function Outcome(props: {
  jumps: Jumps;
  repositories: Repository[];
  /** Returns nothing if it couldn't ask now. */
  onTrust: (repository: Repository) => Promise<unknown> | undefined;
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
      if (onTrust(untrusted)) forget();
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
  const path = shownName(pathFrom(repository, tab));
  return isLibraryFile({ path })
    ? path.slice(1).split("/")
    : [repository.name, ...path.split("/")];
}
