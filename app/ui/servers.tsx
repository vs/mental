import {
  ChevronDown,
  ChevronUp,
  CircleCheck,
  Hourglass,
  TriangleExclamationPoint,
} from "lucide-react";
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
} from "react";
import type {
  Host,
  OpenFile,
  Params,
  Place,
  Reply,
  Repository,
  ServerStatus,
  Workspace,
} from "../host/contract.ts";
import { brokenOff } from "./answers.ts";
import { useCommandOf } from "./command-button.tsx";
import { languageOf } from "./highlight.ts";
import { useRestoreLostFocusAfter } from "./lost-focus.ts";
import { Problem } from "./problem.tsx";
import { type Refusal, useRefusal, useRefusals } from "./refusal.ts";
import type { Tab } from "./state/tabs.ts";
import { StateText } from "./state-text.tsx";
import { LANGUAGE_NAMES } from "./wording.ts";

type Server = Params<"servers.restart">;

export type KnownServers = ReturnType<typeof useServers>;

/** Keeps the servers of the open files running, and follows how they are. */
export function useServers(
  host: Host,
  workspace: Workspace | undefined,
  tabs: Tab[],
) {
  const [statuses, setStatuses] = useState<ServerStatus[]>([]);
  const { refusal, ask } = useRefusal();
  const actions = useServerActions(host, statuses);
  const repositories = workspace?.repositories;
  const needed = JSON.stringify(neededServers(tabs, repositories ?? []));
  const keep = (servers: Server[]) =>
    ask(() => host.request("servers.keep", { servers }));

  useEffect(() => host.on("servers.changed", setStatuses), [host]);
  const keepNeeded = useEffectEvent(keep);
  // Asked again with each list: a folder that was located lost its servers.
  useEffect(() => {
    if (repositories) keepNeeded(JSON.parse(needed));
  }, [repositories, needed]);

  const statusOf = (file: OpenFile) =>
    statuses.find(
      ({ repository, language }) =>
        repository === file.repository && language === languageOf(file.path),
    );

  /** Doesn't wait while the server loads: that can take minutes. */
  async function signatureOf(place: Place): Promise<Reply<string | null>> {
    const status = statusOf(place);
    if (status?.state === "loading") {
      const message = `The language server for ${LANGUAGE_NAMES[status.language]} is still loading. Try again in a moment.`;
      return { ok: false, error: { category: "unavailable", message } };
    }
    return host.request("navigation.hover", place).catch(brokenOff);
  }

  const again = () => keep(JSON.parse(needed));
  return {
    host,
    statuses,
    ...actions,
    isReadyFor: (file: OpenFile) => statusOf(file)?.state === "ready",
    signatureOf,
    refusal: refusal && { ...refusal, again },
  };
}

const keyOf = ({ repository, language }: Server) => `${repository} ${language}`;

/** What the user can do about a server with a problem. */
function useServerActions(host: Host, statuses: ServerStatus[]) {
  const { refusals, ask, drop } = useRefusals();
  const troubled = statuses.filter(({ problem }) => problem).map(keyOf);
  // Otherwise a refusal would come back with its server's next problem.
  for (const key of refusals.keys()) if (!troubled.includes(key)) drop(key);

  return {
    restart: (server: Server) =>
      void ask(keyOf(server), () => host.request("servers.restart", server)),
    pick: (server: Server) =>
      void ask(keyOf(server), () => host.request("servers.pick", {})),
    refusalOf: (server: Server) => refusals.get(keyOf(server)),
  };
}

/** Those that the open files need and that may run, each once. */
function neededServers(tabs: Tab[], repositories: Repository[]) {
  return repositories.flatMap(({ id, languages, state, trusted }) => {
    const opened = tabs
      .filter(({ repository, waits }) => repository === id && !waits)
      .map(({ path }) => languageOf(path));
    return languages
      .filter((language) => opened.includes(language))
      .filter((language) => language !== "rust" || trusted)
      .filter(() => state === "present")
      .map((language) => ({ repository: id, language }));
  });
}

interface Shown {
  status: ServerStatus;
  language: string;
  repository: string;
}

/** How the servers of the shown workspace are, at the window's bottom right. */
export function Servers(props: {
  servers: KnownServers;
  repositories: Repository[];
  /** What takes the focus when the last problem is gone. */
  focusAfterLast: RefObject<HTMLElement | null>[];
  /** What else is said there, before the servers. */
  children: ReactNode;
}) {
  const { servers, repositories, focusAfterLast, children } = props;
  const shown = servers.statuses.flatMap((status): Shown[] => {
    const repository = repositories.find(({ id }) => id === status.repository);
    if (!repository) return [];
    const language = LANGUAGE_NAMES[status.language];
    return [{ status, language, repository: repository.name }];
  });
  const troubled = shown.filter(({ status }) => status.problem);
  const { isOpen, toggle } = useOpenUntilClosed(shown, servers.refusal);
  const isMarked = troubled.length > 0 || servers.refusal !== undefined;
  const mark = markOf(troubled, isOpen ? 0 : timesRefused(troubled, servers));
  return (
    <div className="servers">
      {children}
      <Running shown={shown} />
      <div
        role="status"
        aria-label="Closed language server problems"
        className="only-spoken"
      >
        {isMarked && !isOpen && mark}
      </div>
      {isMarked && (
        <Problems
          troubled={troubled}
          servers={servers}
          isOpen={isOpen}
          mark={mark}
          onToggle={toggle}
          focusAfterLast={focusAfterLast}
        />
      )}
    </div>
  );
}

/** There from the start, or a screen reader wouldn't say its first words. */
function Running({ shown }: { shown: Shown[] }) {
  const loading = shown.filter(({ status }) => status.state === "loading");
  const ready = shown.filter(({ status }) => status.state === "ready");
  const languages = new Set(ready.map(({ language }) => language));
  const [first] = loading;
  return (
    <div role="status" aria-label="Language servers">
      {first && (
        <span className="server-state">
          <Hourglass size={14} />
          <StateText>
            {loading.length === 1
              ? `Loading ${first.language} in ${first.repository}`
              : `Loading ${loading.length} language servers`}
          </StateText>
        </span>
      )}
      {!first && languages.size > 0 && (
        <span className="server-state">
          <CircleCheck size={14} />
          <StateText>{`${[...languages].sort().join(" and ")} ready`}</StateText>
        </span>
      )}
    </div>
  );
}

/**
 * Whether the problems are open: from the first one on, until the user closes
 * them, and again from the first one after all of those were solved. A server
 * that had a problem and loads again hasn't solved it.
 */
function useOpenUntilClosed(shown: Shown[], refusal: Refusal | undefined) {
  const [closedOver, setClosedOver] = useState<string[]>();
  const unsolved = shown
    .map(({ status }) => status)
    .filter(
      (status) =>
        status.problem ||
        (status.state === "loading" && closedOver?.includes(keyOf(status))),
    )
    .map(keyOf);
  if (closedOver && unsolved.length === 0 && !refusal) {
    setClosedOver(undefined);
  } else if (closedOver && closedOver.join() !== unsolved.join()) {
    setClosedOver(unsolved);
  }
  return {
    isOpen: !closedOver,
    toggle: () => setClosedOver(closedOver ? undefined : unsolved),
  };
}

function Problems(props: {
  troubled: Shown[];
  servers: KnownServers;
  isOpen: boolean;
  mark: string;
  onToggle: () => void;
  focusAfterLast: RefObject<HTMLElement | null>[];
}) {
  const { troubled, servers, isOpen, mark, onToggle, focusAfterLast } = props;
  const { refusal } = servers;
  const toggle = useRef<HTMLButtonElement>(null);
  useRestoreLostFocusAfter(refusal !== undefined, toggle);
  useRestoreLostFocusAfter(true, ...focusAfterLast);
  const Arrow = isOpen ? ChevronDown : ChevronUp;
  return (
    <>
      {isOpen && (
        <section
          className="server-problems"
          aria-label="Language server problems"
        >
          {troubled.map((each) => (
            <TroubledServer
              key={keyOf(each.status)}
              troubled={each}
              refusal={servers.refusalOf(each.status)}
              toggle={toggle}
            />
          ))}
          {refusal && <Refused {...refusal} />}
        </section>
      )}
      <button
        ref={toggle}
        type="button"
        className="server-state"
        aria-expanded={isOpen}
        onClick={onToggle}
      >
        <TriangleExclamationPoint size={14} className="warning" />
        <StateText>{mark}</StateText>
        <Arrow size={14} />
      </button>
    </>
  );
}

function timesRefused(troubled: Shown[], servers: KnownServers): number {
  return [
    servers.refusal,
    ...troubled.map(({ status }) => servers.refusalOf(status)),
  ].reduce((sum, refusal) => sum + (refusal?.times ?? 0), 0);
}

function markOf(troubled: Shown[], refused: number): string {
  const title = titleOf(troubled);
  if (refused === 0) return title;
  return `${title}, ${refused} ${refused === 1 ? "request" : "requests"} refused`;
}

function titleOf(troubled: Shown[]): string {
  const [first] = troubled;
  if (!first) return "Language servers failed";
  const isAll = troubled.every(({ status }) => status.state === "failed");
  if (troubled.length > 1) {
    return `${troubled.length} language servers ${isAll ? "failed" : "have problems"}`;
  }
  return `${first.language} ${isAll ? "failed" : "is incomplete"} in ${first.repository}`;
}

function TroubledServer(props: {
  troubled: Shown;
  refusal: Refusal | undefined;
  toggle: RefObject<HTMLElement | null>;
}) {
  const { troubled, refusal, toggle } = props;
  const { repository, language, problem } = troubled.status;
  // Only servers with a problem are shown here.
  const { message, command, said, asksProgram } = problem as NonNullable<
    ServerStatus["problem"]
  >;
  useRestoreLostFocusAfter(true, toggle);
  useRestoreLostFocusAfter(refusal !== undefined, toggle);
  const commandOf = useCommandOf();
  const button = (label: string, action: string) => ({
    label,
    onClick: commandOf(`${action}:${repository}:${language}`).run,
  });
  const title = useId();
  return (
    <article aria-labelledby={title}>
      <h2 id={title}>
        {troubled.language} in {troubled.repository}
      </h2>
      <Problem
        message={message}
        command={command}
        said={said}
        buttons={[
          button("Restart", "server.restart"),
          ...(asksProgram
            ? [button("Pick another program…", "server.pick")]
            : []),
        ]}
      />
      {refusal && <Refused {...refusal} />}
    </article>
  );
}

function Refused({ error, again }: Refusal) {
  return (
    <Problem
      message={error.message}
      buttons={[{ label: "Try again", onClick: again }]}
    />
  );
}
