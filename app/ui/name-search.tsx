import { Braces, FileSearch, SquareTerminal } from "lucide-react";
import { type RefObject, useEffect, useMemo, useState } from "react";
import type {
  Host,
  NamedPlace,
  Params,
  Payload,
  Reply,
  Repository,
  ServerStatus,
  Workspace,
} from "../host/contract.ts";
import { shownName } from "../host/raw-name.ts";
import { brokenOff } from "./answers.ts";
import { BuildActions, type KnownBuilds } from "./build.tsx";
import { CommandButton, useCommand } from "./command-button.tsx";
import { PICKERS, type Picked } from "./commands.ts";
import { Picker, type PickerItem } from "./picker.tsx";
import { Problem, RepositoryProblems } from "./problem.tsx";
import type { KnownServers } from "./servers.tsx";
import { fileName, type Labels, labelsOf, tabId } from "./state/tabs.ts";
import { counted, listed } from "./wording.ts";

/** So that the letters of a word typed at once ask for one search. */
const PAUSE_MS = 100;

type What = Params<"names.search">["what"];

const WORDS = {
  files: { label: "Search files", one: "file", more: "files" },
  symbols: { label: "Search symbols", one: "symbol", more: "symbols" },
};

/** The picker that is open, until the workspace is another one. */
export function usePicked(workspace: Workspace | undefined) {
  const [open, setOpen] = useState<{ what: Picked; workspace?: string }>();
  if (open && open.workspace !== workspace?.id) setOpen(undefined);
  return {
    what: open?.what,
    toggle: (what: Picked) =>
      setOpen(
        open?.what === what
          ? undefined
          : { what, ...(workspace && { workspace: workspace.id }) },
      ),
    close: () => setOpen(undefined),
  };
}

/** The strip at the left of the window. */
export function Actions(props: { builds: KnownBuilds }) {
  return (
    <section className="actions" aria-label="Actions">
      <CommandButton id={PICKERS.files}>
        <FileSearch size={18} />
      </CommandButton>
      <CommandButton id={PICKERS.symbols}>
        <Braces size={18} />
      </CommandButton>
      <BuildActions builds={props.builds} />
      <CommandButton id={PICKERS.commands}>
        <SquareTerminal size={18} />
      </CommandButton>
    </section>
  );
}

/** What a search has told so far, or the one before it had. */
interface Heard {
  query: string;
  results: NamedPlace[];
  more: number;
  isCut: boolean;
  waiting: string[];
  problems: Payload<"names.found">["problems"];
  refusal?: string;
  /** The attempt that ended last. */
  over?: string;
}

const nothingHeard: Heard = {
  query: "",
  results: [],
  more: 0,
  isCut: false,
  waiting: [],
  problems: [],
};

/** The results of before stay until there are new ones, but nothing else does. */
function heardOf(held: Heard, told: Payload<"names.found">, asked: Asked) {
  const { waiting, problems } = told;
  const isOver = waiting.length === 0;
  const { over, refusal: _, ...before } = held;
  const isNews = isOver || told.results.length > 0 || held === nothingHeard;
  if (!isNews) return { ...before, waiting, problems };
  const { results, more, isCut } = told;
  const { query, attempt } = asked;
  const news = { query, results, more, isCut, waiting, problems };
  return isOver ? { ...news, over: attempt } : news;
}

interface Asked {
  query: string;
  /** Another one asks again. */
  attempt: string;
}

/** Asks for the newest query, unless there is no workspace to ask about. */
function useHeard(
  host: Host,
  what: What,
  workspace: string | undefined,
  { query, attempt }: Asked,
): Heard {
  const [heard, setHeard] = useState(nothingHeard);
  useEffect(() => {
    if (!workspace) {
      setHeard(nothingHeard);
      return;
    }
    let end = () => {};
    const typing = setTimeout(() => {
      end = searchNames(host, { workspace, what, query }, (told) =>
        setHeard((held) =>
          typeof told === "string"
            ? { ...nothingHeard, query, refusal: told, over: attempt }
            : heardOf(held, told, { query, attempt }),
        ),
      );
    }, PAUSE_MS);
    return () => {
      clearTimeout(typing);
      end();
    };
  }, [host, what, workspace, query, attempt]);
  return heard;
}

/** Hears what is found, or why the search was refused. The result ends it. */
function searchNames(
  host: Host,
  asked: Omit<Params<"names.search">, "search">,
  hear: (told: Payload<"names.found"> | string) => void,
): () => void {
  const search = crypto.randomUUID();
  let isOver = false;
  const stop = host.on("names.found", (told) => {
    if (told.search === search) hear(told);
  });
  host
    .request("names.search", { search, ...asked })
    .catch(brokenOff)
    .then((reply) => {
      if (!isOver && !reply.ok) hear(reply.error.message);
    });
  return () => {
    isOver = true;
    stop();
    host.request("names.cancel", { search }).catch(brokenOff);
  };
}

/** The query, and what is known of it in the repositories still in the workspace. */
function useNames(host: Host, what: What, workspace: Workspace | undefined) {
  const [query, setQuery] = useState("");
  const [again, setAgain] = useState(0);
  const repositories = workspace?.repositories ?? [];
  // Another trust or folder can find what was missed before.
  const attempt = JSON.stringify([again, query, repositories]);
  const isAsked =
    repositories.length > 0 && (what === "files" || query.trim() !== "");
  const asked = isAsked ? workspace?.id : undefined;
  const heard = useHeard(host, what, asked, { query, attempt });
  const labels = useMemo(
    () => labelsOf(workspace?.repositories ?? []),
    [workspace],
  );
  const results = useMemo(
    () => heard.results.filter(({ place }) => labels.has(place.repository)),
    [heard.results, labels],
  );
  return {
    query,
    setQuery,
    askAgain: () => setAgain(again + 1),
    isBusy: isAsked && heard.over !== attempt,
    status: isAsked
      ? statusOf(WORDS[what], heard, {
          names: heard.waiting.flatMap((id) => labels.get(id) ?? []),
          count: heard.query === query ? results.length : 0,
          isOver: heard.over === attempt,
        })
      : whyNotAsked(workspace),
    heard,
    results,
    labels,
  };
}

type SearchedServers = Pick<KnownServers, "host" | "statuses">;

/** Finds files or symbols by name, in all repositories of the workspace. */
export function NameSearch(props: {
  servers: SearchedServers;
  what: What;
  workspace: Workspace | undefined;
  onOpen: (found: NamedPlace) => void;
  onTrust: (repository: Repository) => Promise<Reply<unknown>> | undefined;
  onClose: () => void;
  focusAfterwards: RefObject<HTMLElement | null>[];
}) {
  const { servers, what, workspace, onOpen, onClose } = props;
  const names = useNames(servers.host, what, workspace);
  const { heard, results, labels, isBusy } = names;
  const manage = useCommand("workspace.manage");
  const items = useMemo(
    () => results.map((found) => itemOf(found, labels)),
    [results, labels],
  );

  return (
    <Picker
      label={WORDS[what].label}
      placeholder={`Search ${what} by name`}
      query={names.query}
      onQuery={names.setQuery}
      found={{
        query: heard.query,
        items,
        isGone: ({ place }) => !labels.has(place.repository),
      }}
      isBusy={isBusy}
      status={names.status}
      onChoose={onOpen}
      onClose={onClose}
      focusAfterwards={props.focusAfterwards}
    >
      {!workspace?.repositories.length && (
        <button
          type="button"
          aria-disabled={!manage.isEnabled}
          onClick={() => {
            if (!manage.isEnabled) return;
            onClose();
            manage.run();
          }}
        >
          Manage workspaces…
        </button>
      )}
      <Missed
        servers={servers}
        heard={heard}
        isBusy={isBusy}
        repositories={workspace?.repositories ?? []}
        labels={labels}
        onTrust={props.onTrust}
        onAgain={names.askAgain}
      />
    </Picker>
  );
}

interface Now {
  names: string[];
  count: number;
  isOver: boolean;
}

function statusOf(words: (typeof WORDS)[What], heard: Heard, now: Now) {
  if (heard.refusal) return "";
  const found = foundOf(words, heard, now);
  const hasOthers = found !== "" && (heard.more > 0 || heard.isCut);
  return [
    ...(found === "" ? [] : [found]),
    ...(hasOthers ? ["Type more of the name to see others."] : []),
    ...(now.names.length > 0 ? [`Still searching ${listed(now.names)}…`] : []),
  ].join(" ");
}

function foundOf(
  words: (typeof WORDS)[What],
  { more, isCut }: Heard,
  { count, isOver }: Now,
): string {
  if (count === 0) return isOver ? `No ${words.more} found.` : "";
  const all = counted(count + more, words.one, words.more);
  if (more > 0)
    return `The best ${count} of ${isCut ? "more than " : ""}${all}.`;
  return isCut ? `More than ${all}.` : `${all}.`;
}

function whyNotAsked(workspace: Workspace | undefined): string {
  if (!workspace) return "No workspace is open, so there is nothing to search.";
  return workspace.repositories.length > 0
    ? "Type a part of a symbol's name."
    : "The workspace has no folder, so there is nothing to search.";
}

type Missing = Heard["problems"][number] & { holder: Repository };

/** What the user did about a problem, and the newest of it that was refused. */
function useSolving(props: {
  host: Host;
  onTrust: (repository: Repository) => Promise<Reply<unknown>> | undefined;
  onAgain: () => void;
}) {
  const { host, onTrust, onAgain } = props;
  const [refused, setRefused] = useState<Missing>();

  async function solve(
    problem: Missing,
    asked: Promise<Reply<unknown>> | undefined,
  ) {
    setRefused(undefined);
    const reply = await asked;
    if (reply?.ok !== false) return;
    const { message } = reply.error;
    setRefused({ ...problem, message, command: null, asksTrust: false });
  }

  return {
    refused,
    trust: (problem: Missing) => solve(problem, onTrust(problem.holder)),
    /** The new search waits for the server that starts. */
    restart(problem: Missing, { repository, language }: ServerStatus) {
      const server = { repository, language };
      solve(problem, host.request("servers.restart", server).catch(brokenOff));
      onAgain();
    },
  };
}

/** Why names can be missing, and what the user can do about it. */
function Missed(props: {
  servers: SearchedServers;
  heard: Heard;
  isBusy: boolean;
  repositories: Repository[];
  labels: Labels;
  onTrust: (repository: Repository) => Promise<Reply<unknown>> | undefined;
  onAgain: () => void;
}) {
  const { heard, repositories, labels, onTrust, onAgain } = props;
  const { host, statuses } = props.servers;
  const { refusal, problems } = heard;
  const { refused, trust, restart } = useSolving({ host, onTrust, onAgain });
  // In the order of the repositories.
  const missing = repositories.flatMap((holder) =>
    problems
      .filter(({ repository }) => repository === holder.id)
      .map((problem) => ({ ...problem, holder })),
  );
  const isUnsolved = missing.some(
    ({ repository }) => repository === refused?.repository,
  );

  function buttonsFor(problem: Missing) {
    const { repository, message } = problem;
    if (problem.asksTrust) {
      const label = `Trust ${labels.get(repository)}`;
      return [{ label, onClick: () => trust(problem) }];
    }
    /** It answers nothing more until it is restarted. */
    const failed = statuses.find(
      (server) =>
        server.repository === repository &&
        server.state === "failed" &&
        server.problem?.message === message,
    );
    return failed
      ? [{ label: "Restart", onClick: () => restart(problem, failed) }]
      : [];
  }

  return (
    <>
      {refusal && <Problem message={refusal} />}
      <RepositoryProblems
        problems={refused && isUnsolved ? [refused, ...missing] : missing}
        labels={labels}
        buttonsFor={buttonsFor}
      />
      {!props.isBusy && (refusal || missing.length > 0) && (
        <button type="button" onClick={onAgain}>
          Search again
        </button>
      )}
    </>
  );
}

function itemOf(found: NamedPlace, labels: Labels): PickerItem<NamedPlace> {
  const { place, symbol } = found;
  const path = shownName(place.path);
  const line = place.line + 1;
  const repository = labels.get(place.repository);
  const name = symbol?.name ?? fileName(place.path);
  const container = symbol?.container;
  const kind =
    symbol && (container ? `${symbol.kind} in ${container}` : symbol.kind);
  const spoken = symbol
    ? [name, kind, repository, `${path} line ${line}`]
    : [name, repository, path];
  return {
    key: `${tabId(place)}:${place.line}:${place.column}`,
    value: found,
    spoken: spoken.join(", "),
    shown: (
      <>
        <span>
          {name}
          {kind && <small>{kind}</small>}
        </span>
        <small>{repository}</small>
        <small className="path-end">
          <bdi dir="ltr">{symbol ? `${path}:${line}` : path}</bdi>
        </small>
      </>
    ),
  };
}
