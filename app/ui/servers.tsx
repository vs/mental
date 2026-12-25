import {
  ChevronDown,
  ChevronUp,
  CircleCheck,
  Hourglass,
  TriangleExclamationPoint,
} from "lucide-react";
import {
  type RefObject,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
} from "react";
import type {
  Host,
  HostError,
  Language,
  Params,
  Place,
  Reply,
  Repository,
  ServerStatus,
  Workspace,
} from "../host/contract.ts";
import { brokenOff } from "./answers.ts";
import { languageOf } from "./highlight.ts";
import { useRestoreLostFocusAfter } from "./lost-focus.ts";
import { Problem } from "./problem.tsx";
import type { OpenFile } from "./state/tabs.ts";

type Server = Params<"servers.restart">;

interface Refusal {
  error: HostError;
  again: () => void;
}

/** Makes requests, and holds why the newest one was refused, if it was. */
function useRefusal() {
  const [refusal, setRefusal] = useState<Refusal>();
  const newest = useRef<Promise<Reply<void>>>(undefined);

  async function ask(request: () => Promise<Reply<void>>): Promise<void> {
    const asked = request();
    newest.current = asked;
    const reply = await asked.catch(brokenOff);
    if (newest.current !== asked) return;
    const again = () => ask(request);
    setRefusal(reply.ok ? undefined : { error: reply.error, again });
  }

  return { refusal, ask };
}

const LANGUAGE_NAMES: Record<Language, string> = {
  python: "Python",
  rust: "Rust",
};

export type KnownServers = ReturnType<typeof useServers>;

/** Keeps the servers of the open files running, and follows how they are. */
export function useServers(
  host: Host,
  workspace: Workspace | undefined,
  files: OpenFile[],
) {
  const [statuses, setStatuses] = useState<ServerStatus[]>([]);
  const { refusal, ask } = useRefusal();
  const repositories = workspace?.repositories;
  const needed = JSON.stringify(neededServers(files, repositories ?? []));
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
    isReadyFor: (file: OpenFile) => statusOf(file)?.state === "ready",
    signatureOf,
    refusal: refusal && { ...refusal, again },
  };
}

/** Those that the open files need and that may run, each once. */
function neededServers(files: OpenFile[], repositories: Repository[]) {
  return repositories.flatMap(({ id, languages, state, trusted }) => {
    const opened = files
      .filter(({ repository }) => repository === id)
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
}) {
  const { servers, repositories, focusAfterLast } = props;
  const shown = servers.statuses.flatMap((status): Shown[] => {
    const repository = repositories.find(({ id }) => id === status.repository);
    if (!repository) return [];
    const language = LANGUAGE_NAMES[status.language];
    return [{ status, language, repository: repository.name }];
  });
  const troubled = shown.filter(({ status }) => status.problem);
  return (
    <div className="servers">
      <Running shown={shown} />
      {(troubled.length > 0 || servers.refusal) && (
        <Problems
          troubled={troubled}
          servers={servers}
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
          Loading{" "}
          {loading.length === 1
            ? `${first.language} in ${first.repository}`
            : `${loading.length} language servers`}
        </span>
      )}
      {!first && languages.size > 0 && (
        <span className="server-state">
          <CircleCheck size={14} />
          {[...languages].sort().join(" and ")} ready
        </span>
      )}
    </div>
  );
}

/** Open from the first failure on, until the user puts it away. */
function Problems(props: {
  troubled: Shown[];
  servers: KnownServers;
  focusAfterLast: RefObject<HTMLElement | null>[];
}) {
  const { troubled, servers, focusAfterLast } = props;
  const { host, refusal } = servers;
  const [isOpen, setIsOpen] = useState(true);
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
              key={`${each.status.repository} ${each.language}`}
              troubled={each}
              host={host}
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
        onClick={() => setIsOpen(!isOpen)}
      >
        <TriangleExclamationPoint size={14} className="warning" />
        {titleOf(troubled)}
        <Arrow size={14} />
      </button>
    </>
  );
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
  host: Host;
  toggle: RefObject<HTMLElement | null>;
}) {
  const { troubled, host, toggle } = props;
  const { refusal, ask } = useRefusal();
  const { repository, language, problem } = troubled.status;
  // Only servers with a problem are shown here.
  const { message, command, said, asksProgram } = problem as NonNullable<
    ServerStatus["problem"]
  >;
  useRestoreLostFocusAfter(true, toggle);
  useRestoreLostFocusAfter(refusal !== undefined, toggle);
  const restart = {
    label: "Restart",
    onClick: () =>
      ask(() => host.request("servers.restart", { repository, language })),
  };
  const pick = {
    label: "Pick another program…",
    onClick: () => ask(() => host.request("servers.pick", {})),
  };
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
        buttons={asksProgram ? [restart, pick] : [restart]}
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
