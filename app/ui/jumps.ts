import { useEffect, useEffectEvent, useLayoutEffect, useState } from "react";
import type {
  FileContent,
  Found,
  Host,
  Place,
  Reply,
  Repository,
  Workspace,
} from "../host/contract.ts";
import { shownName } from "../host/raw-name.ts";
import { brokenOff } from "./answers.ts";
import { languageOf } from "./highlight.ts";
import type { Corner } from "./names.ts";
import type { OpenFiles } from "./open-files.ts";
import type { FileTarget, Target } from "./state/address.ts";
import { isSamePlace, type Spot } from "./state/history.ts";
import { isMarkdown } from "./state/markdown.ts";
import { fileName, tabId } from "./state/tabs.ts";

/** A name whose declaration is asked for, and where it stands. */
interface Asked {
  name: string;
  place: Place;
  corner: Corner;
  /** What a link found already, so it isn't asked for again. */
  found?: Found[] | undefined;
}

/** What a jump leaves to say or to choose. */
type Outcome =
  | {
      message: string;
      /** Trust in it would let the jump go on. */
      untrusted?: Repository | undefined;
    }
  | { asked: Asked; choices: Found[] };

/** Where to go. What is found has no scroll or text of its own. */
interface Goal extends Spot {
  problem?: string | null;
}

interface Awaited {
  /** For a declaration; a link of a page asks for none. */
  asked?: Asked;
  resultIn: (repositories: Repository[]) => Goal | Outcome | undefined;
}

const NO_NAME =
  "There is no name at the cursor. Put the cursor on a name, then";

export type Jumps = ReturnType<typeof useJumps>;

/**
 * Goes to declarations, and from one to its usages. The newest jump counts,
 * until the user moves on.
 */
export function useJumps(
  host: Host,
  files: OpenFiles,
  workspace: Workspace | undefined,
  onUsages: (name: string, place: Place) => void,
) {
  const repositories = workspace?.repositories ?? [];
  const pageOf = (tab: string | undefined) => `${workspace?.id} ${tab}`;
  const page = pageOf(files.tabs.selected);
  const { outcome, say, unsay } = useOutcome(page, () => drop());
  const { wait, drop } = useNewest(({ asked, resultIn }: Awaited) => {
    const result = resultIn(repositories);
    if (result) follow(asked, result);
  });

  function forget(): void {
    drop();
    unsay();
  }

  function sayInstead(message: string | null | undefined): void {
    forget();
    if (message) say({ message });
  }

  function goTo({ problem, ...spot }: Goal): void {
    const { place } = spot;
    forget();
    if (!isAdded(place, repositories)) {
      say({ message: removedWith(place) });
      return;
    }
    files.visit(spot);
    if (problem) say({ message: problem }, pageOf(tabId(place)));
  }

  function follow(asked: Asked | undefined, result: Goal | Outcome): void {
    if (!("place" in result)) say(result);
    else if (asked && isSamePlace(result.place, asked.place)) {
      sayInstead(result.problem);
      onUsages(asked.name, asked.place);
    } else goTo(result);
  }

  return {
    outcome: stillWhole(outcome, repositories),
    forget,
    goTo,
    ask(asked: Asked): void {
      unsay();
      wait(declared(host, asked));
    },
    choose: follow,
    /** Where a link of a page leads. A file that can't be read isn't opened. */
    followLink(target: Target): void {
      forget();
      if (target.kind === "refused") say({ message: target.why });
      else wait(followed(host, target));
    },
    say: sayInstead,
    /** `next` is what to do once the cursor is on a name. */
    sayNoName: (next: string) => sayInstead(`${NO_NAME} ${next}`),
  };
}

/** What is said about a page, until the user leaves it. */
function useOutcome(page: string, onLeave: () => void) {
  const [shown, setShown] = useState<{ outcome: Outcome; page: string }>();
  const leavePage = useEffectEvent((reached: string) => {
    onLeave();
    setShown((held) => (held?.page === reached ? held : undefined));
  });
  useLayoutEffect(() => leavePage(page), [page]);
  return {
    outcome: shown?.outcome,
    say: (outcome: Outcome, on = page) => setShown({ outcome, page: on }),
    unsay: () => setShown(undefined),
  };
}

/** What a link to a declaration needs; nothing of it changes what is shown. */
export const declarationsOf = (host: Host) => ({
  declarationOf: (place: Place) =>
    host.request("navigation.declaration", place).catch(brokenOff),
  /** Another text, server or set of repositories can have other answers. */
  onOutdated(act: () => void): () => void {
    const stops = [
      host.on("files.changed", act),
      host.on("servers.changed", act),
      host.on("workspace.changed", act),
    ];
    return () => {
      for (const stop of stops) stop();
    };
  },
});

/** Tells the answer that is waited for last, unless it was dropped. */
function useNewest<Answer>(onAnswer: (answer: Answer) => void) {
  const [awaited, setAwaited] = useState<Promise<Answer>>();
  const tell = useEffectEvent(onAnswer);
  useEffect(() => {
    let isNewest = true;
    awaited?.then((answer) => isNewest && tell(answer));
    return () => {
      isNewest = false;
    };
  }, [awaited]);
  return { wait: setAwaited, drop: () => setAwaited(undefined) };
}

async function declared(host: Host, asked: Asked): Promise<Awaited> {
  const { place, found } = asked;
  const reply = found
    ? { ok: true as const, value: found }
    : await declarationsOf(host).declarationOf(place);
  return {
    asked,
    resultIn: (repositories) => resultOf(asked, reply, repositories),
  };
}

const followed = async (
  host: Host,
  target: Exclude<Target, { kind: "refused" }>,
): Promise<Awaited> => {
  const result = await resultOfLink(host, target);
  return { resultIn: () => result };
};

async function resultOfLink(
  host: Host,
  target: Exclude<Target, { kind: "refused" }>,
): Promise<Goal | Outcome | undefined> {
  if (target.kind === "web") {
    const { address } = target;
    const reply = await host.request("web.open", { address }).catch(brokenOff);
    return reply.ok ? undefined : { message: reply.error.message };
  }
  const { repository, path } = target.file;
  const reply: Reply<FileContent> = await host
    .request("files.read", { repository, path })
    .catch(brokenOff);
  if (!reply.ok) return { message: reply.error.message };
  if (reply.value.kind === "deleted") return { message: missing(path) };
  return goalOf(target);
}

const missing = (path: string) =>
  `There is no file ${shownName(path)}. It may have been moved or renamed since the link was written.`;

function goalOf({ file, line, heading }: FileTarget): Goal {
  const isPage = line === undefined && isMarkdown(file.path);
  return {
    place: { ...file, line: line ?? 0, column: 0 },
    view: isPage ? "page" : "source",
    heading,
  };
}

const removedWith = ({ path }: Place) =>
  `${fileName(path)} is in a repository that was removed from this workspace. Its files stay where they are: add it again in Manage Workspaces to open them.`;

function resultOf(
  asked: Asked,
  reply: Reply<Found[]>,
  repositories: Repository[],
): Outcome | Found {
  if (!reply.ok) {
    const { repository, path } = asked.place;
    const untrusted =
      languageOf(path) === "rust"
        ? repositories.find(({ id, trusted }) => id === repository && !trusted)
        : undefined;
    return { message: reply.error.message, untrusted };
  }
  const inWorkspace = reply.value.filter(({ place }) =>
    isAdded(place, repositories),
  );
  if (inWorkspace.length > 1) return { asked, choices: inWorkspace };
  const only = inWorkspace[0] ?? reply.value[0];
  return only ?? { message: `No declaration found for ${asked.name}.` };
}

/** A list closes when one of its repositories is removed. */
function stillWhole(
  outcome: Outcome | undefined,
  repositories: Repository[],
): Outcome | undefined {
  const isWhole =
    !outcome ||
    !("choices" in outcome) ||
    outcome.choices.every(({ place }) => isAdded(place, repositories));
  return isWhole ? outcome : undefined;
}

function isAdded({ repository }: Place, repositories: Repository[]): boolean {
  return repositories.some(({ id }) => id === repository);
}
