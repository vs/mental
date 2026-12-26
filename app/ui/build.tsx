import {
  Ban,
  CircleCheck,
  Hammer,
  Hourglass,
  ListChecks,
  Square,
  TriangleExclamationPoint,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import {
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useState,
} from "react";
import type {
  Build,
  BuildEnd,
  Host,
  HostError,
  Reply,
  Repository,
  Workspace,
} from "../host/contract.ts";
import { brokenOff } from "./answers.ts";
import { IconButton } from "./icon-button.tsx";
import { ModelMark, ModelPiece, useModels } from "./models.tsx";
import { shortcutText, useShortcut } from "./shortcuts.ts";
import { counted } from "./wording.ts";

/** How the newest build of a repository is, as far as the page knows. */
export interface BuildState {
  build: Build | undefined;
  /** From the press until the build has ended. */
  isBusy: boolean;
  /** Whether it is to end, by a press that was neither refused nor done yet. */
  isCanceling: boolean;
  /** Why the newest press did nothing. */
  refusal: HostError | undefined;
}

export type KnownBuilds = ReturnType<typeof useBuilds>;

/** The workspace's builds and models, and which of them is in the panel at the right. */
export function useBuilds(
  host: Host,
  workspace: Workspace | undefined,
  /** The repository of the file that is shown. */
  inFront: string | undefined,
) {
  const { builds, news, unlisted, list } = useToldBuilds(host);
  const { presses, press } = usePresses(host);
  const models = useModels(host, workspace);
  const [shown, setShown] = useState<{
    id: string;
    takesFocus: boolean;
    /** Another one opens the panel anew. */
    opening: string;
  }>();
  const repositories = workspace?.repositories ?? [];
  const repository = repositories.find(({ id }) => id === shown?.id);

  const stateOf = ({ path }: Repository) =>
    stateFrom(builds.get(path), presses.get(path));
  const isKnown = ({ path }: Repository) =>
    builds.has(path) || presses.has(path);
  // Otherwise it would come back, and take the focus, with its repository.
  if (shown && !(repository && isKnown(repository))) setShown(undefined);

  const buildable = repositories.filter(canBuild);
  const open = ({ id }: Repository, takesFocus: boolean) =>
    setShown({ id, takesFocus, opening: crypto.randomUUID() });
  const show = (repository: Repository) => open(repository, true);
  const close = () => setShown(undefined);
  const next = firstToShow(repositories, builds, inFront);
  return {
    unlisted,
    list,
    news: news && newsOf(news, repositories),
    stateOf,
    models,
    /** The one in front, or the only one there is. */
    chosen:
      buildable.find(({ id }) => id === inFront) ??
      (buildable.length === 1 ? buildable[0] : undefined),
    shown: shown && repository && { ...shown, repository },
    show,
    close,
    toggle: shown ? close : next && (() => show(next)),
    /** The focus stays at the button, for the build takes a while. */
    start(repository: Repository): void {
      open(repository, false);
      press(repository.path, "build.start", () =>
        host.request("build.start", { repository: repository.id }),
      );
    },
    cancel({ path }: Repository): void {
      press(path, "build.cancel", () => host.request("build.cancel", { path }));
    },
  };
}

function stateFrom(
  build: Build | undefined,
  press: Press | undefined,
): BuildState {
  const isRunning = build?.end === null;
  const isHeld = press?.request === "build.start" && isRunning;
  return {
    build,
    isBusy: isRunning || isPending(press, "build.start"),
    isCanceling: isPending(press, "build.cancel"),
    refusal: isHeld ? undefined : press?.refusal,
  };
}

/** The newest build of every folder that the app knows, by the folder. */
function useToldBuilds(host: Host) {
  const [builds, setBuilds] = useState<ReadonlyMap<string, Build>>(new Map());
  const [news, setNews] = useState<Build>();
  const [unlisted, setUnlisted] = useState<HostError>();

  const list = useCallback(async () => {
    const reply = await host.request("build.list", {}).catch(brokenOff);
    setUnlisted(reply.ok ? undefined : reply.error);
    if (!reply.ok) return;
    const listed = reply.value.map((build) => [build.path, build] as const);
    // What was heard of meanwhile is newer.
    setBuilds((held) => new Map([...listed, ...held]));
  }, [host]);

  useEffect(() => {
    const stop = host.on("build.changed", (build) => {
      setBuilds((held) => new Map(held).set(build.path, build));
      setNews(build);
    });
    list();
    return stop;
  }, [host, list]);

  return { builds, news, unlisted, list };
}

interface Press {
  request: "build.start" | "build.cancel";
  /** Why it did nothing; none while it is under way. */
  refusal?: HostError;
}

const isPending = (press: Press | undefined, request: Press["request"]) =>
  press?.request === request && !press.refusal;

type Presses = ReadonlyMap<string, Press>;

const without = (path: string) => (held: Presses) =>
  new Map([...held].filter(([at]) => at !== path));

/** The newest press for each folder, until its build has started or ended. */
function usePresses(host: Host) {
  const [presses, setPresses] = useState<Presses>(new Map());

  useEffect(
    () => host.on("build.changed", ({ path }) => setPresses(without(path))),
    [host],
  );

  async function press(
    path: string,
    request: Press["request"],
    ask: () => Promise<Reply<void>>,
  ): Promise<void> {
    setPresses((held) => new Map(held).set(path, { request }));
    const reply = await ask().catch(brokenOff);
    setPresses((held) => {
      // The build runs in another folder if it was located meanwhile.
      if (reply.ok) return without(path)(held);
      const refused = { request, refusal: reply.error };
      return held.has(path) ? new Map(held).set(path, refused) : held;
    });
  }

  return { presses, press };
}

/** The one in front if it has a build, or else the one built last. */
function firstToShow(
  repositories: Repository[],
  builds: ReadonlyMap<string, Build>,
  inFront: string | undefined,
): Repository | undefined {
  const built = [...builds.values()]
    .sort((one, other) => other.startedAt - one.startedAt)
    .flatMap(({ path }) => repositories.find((r) => r.path === path) ?? []);
  return built.find(({ id }) => id === inFront) ?? built[0];
}

const canBuild = ({ languages }: Repository) => languages.includes("python");

/** In the strip at the left of the window. */
export function BuildActions({ builds }: { builds: KnownBuilds }) {
  const { chosen, news } = builds;
  const toggle = () => builds.toggle?.();
  useShortcut("J", toggle);
  return (
    <>
      <BuildButton
        label={
          chosen
            ? `Build model: ${chosen.name}`
            : "Build model: open a file of a Python repository first"
        }
        repository={chosen}
        builds={builds}
      >
        {(Icon) => <Icon size={18} />}
      </BuildButton>
      <IconButton
        label="Problems"
        shortcut={shortcutText("J")}
        disabled={!builds.toggle}
        onClick={toggle}
      >
        <ListChecks size={18} />
      </IconButton>
      <div role="status" aria-label="Model builds" className="only-spoken">
        {news}
      </div>
    </>
  );
}

/** Beside a repository's name: builds its model, and shows how that went. */
export function RepositoryBuild(props: {
  repository: Repository;
  builds: KnownBuilds;
}) {
  const { repository, builds } = props;
  if (!canBuild(repository)) return null;
  const { name } = repository;
  const result = resultOf(builds.stateOf(repository), name);
  return (
    <>
      {result && (
        <IconButton
          label={result.label}
          onClick={() => builds.show(repository)}
        >
          {result.icon}
        </IconButton>
      )}
      <ModelMark model={modelOf(builds, repository)} />
      <BuildButton label={`Build the model of ${name}`} {...props}>
        {(Icon) => <Icon size={15} />}
      </BuildButton>
    </>
  );
}

/**
 * One press starts and cancels, so the later click of a double click would undo
 * the first. A key's click counts none.
 */
const onFirstClick = (act: () => void) => (event: MouseEvent) => {
  if (event.detail <= 1) act();
};

function BuildButton(props: {
  label: string;
  /** None if it isn't clear which. */
  repository: Repository | undefined;
  builds: KnownBuilds;
  children: (icon: LucideIcon) => ReactNode;
}) {
  const { label, repository, builds, children } = props;
  if (!repository) {
    return (
      <IconButton label={label} disabled onClick={() => {}}>
        {children(Hammer)}
      </IconButton>
    );
  }
  const { build, isBusy, isCanceling } = builds.stateOf(repository);
  const { name } = repository;
  if (!isBusy) {
    return (
      <IconButton
        label={label}
        onClick={onFirstClick(() => builds.start(repository))}
      >
        {children(Hammer)}
      </IconButton>
    );
  }
  // The build before it is still there until this one has started.
  const isStarting = build?.end !== null;
  const cancels = isCanceling
    ? `Canceling the build of ${name}`
    : `Cancel the build of ${name}`;
  return (
    <IconButton
      label={isStarting ? `Building the model of ${name}` : cancels}
      disabled={isStarting || isCanceling}
      onClick={onFirstClick(() => builds.cancel(repository))}
    >
      {children(isStarting ? Hammer : Square)}
    </IconButton>
  );
}

/** None while it is being built. */
const modelOf = (builds: KnownBuilds, repository: Repository) =>
  builds.stateOf(repository).isBusy ? undefined : builds.models.of(repository);

/** How the model of the repository in front is, or of the only one. */
export function ChosenModel({ builds }: { builds: KnownBuilds }) {
  const { chosen } = builds;
  return <ModelPiece model={chosen && modelOf(builds, chosen)} />;
}

function resultOf({ build, isBusy, refusal }: BuildState, name: string) {
  if (isBusy) {
    const label = `The model of ${name} is being built`;
    return { label, icon: <Hourglass size={15} /> };
  }
  const end = build?.end;
  if (refusal || end?.kind === "failed") {
    return { label: `The build of ${name} failed`, icon: <Warning /> };
  }
  if (!end) return undefined;
  if (end.kind === "canceled") {
    return {
      label: `The build of ${name} was canceled`,
      icon: <Ban size={15} />,
    };
  }
  const label = `${problemsOf(end)} in ${name}`;
  if (end.code === 1 || !end.hasModel) return { label, icon: <Warning /> };
  const Icon = end.problems.length === 0 ? CircleCheck : ListChecks;
  return { label, icon: <Icon size={15} /> };
}

const Warning = () => (
  <TriangleExclamationPoint size={15} className="warning" />
);

/** "No problems", or how many there are. */
export const problemsOf = ({
  problems: { length },
}: Extract<BuildEnd, { kind: "finished" }>): string =>
  length === 0 ? "No problems" : counted(length, "problem", "problems");

/** For a screen reader: the page shows the same at the repository. */
function newsOf(
  { path, end }: Build,
  repositories: Repository[],
): string | undefined {
  const name = repositories.find((each) => each.path === path)?.name;
  if (!name) return undefined;
  if (!end) return `Building the model of ${name}…`;
  if (end.kind === "failed") return `The model of ${name} couldn't be built.`;
  if (end.kind === "canceled") return `The build of ${name} was canceled.`;
  const problems = problemsOf(end).toLowerCase();
  return end.hasModel
    ? `The model of ${name} is built: ${problems}.`
    : `${name} has no model: ${problems}.`;
}
