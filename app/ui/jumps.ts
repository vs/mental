import { useEffect, useEffectEvent, useLayoutEffect, useState } from "react";
import type {
  Found,
  Host,
  Place,
  Reply,
  Repository,
  Workspace,
} from "../host/contract.ts";
import { brokenOff } from "./answers.ts";
import { languageOf } from "./highlight.ts";
import type { Corner } from "./names.ts";
import type { OpenFiles } from "./open-files.ts";
import { isSamePlace, type Spot } from "./state/history.ts";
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
  const [shown, setShown] = useState<{ outcome: Outcome; page: string }>();
  const repositories = workspace?.repositories ?? [];
  const pageOf = (tab: string | undefined) => `${workspace?.id} ${tab}`;
  const page = pageOf(files.tabs.selected);
  const { ask, drop } = useNewestAnswer(host, (asked, reply) =>
    follow(asked, resultOf(asked, reply, repositories)),
  );
  const say = (outcome: Outcome) => setShown({ outcome, page });

  function forget(): void {
    drop();
    setShown(undefined);
  }

  function goTo(goal: Goal): void {
    const { place, scrollTop, content, installedCopy, problem } = goal;
    forget();
    if (!isAdded(place, repositories)) {
      say({ message: removedWith(place) });
      return;
    }
    files.visit({ place, scrollTop, content, installedCopy });
    const reached = pageOf(tabId(place));
    if (problem) setShown({ outcome: { message: problem }, page: reached });
  }

  function follow(asked: Asked, result: Outcome | Found): void {
    if (!("place" in result)) say(result);
    else if (isSamePlace(result.place, asked.place)) stayAt(asked, result);
    else goTo(result);
  }

  function stayAt({ name, place }: Asked, { problem }: Found): void {
    forget();
    if (problem) say({ message: problem });
    onUsages(name, place);
  }

  const leavePage = useEffectEvent((reached: string) => {
    drop();
    setShown((held) => (held?.page === reached ? held : undefined));
  });
  useLayoutEffect(() => leavePage(page), [page]);

  return {
    outcome: stillWhole(shown?.outcome, repositories),
    forget,
    goTo,
    ask(asked: Asked): void {
      setShown(undefined);
      ask(asked);
    },
    choose: follow,
    /** `next` is what to do once the cursor is on a name. */
    sayNoName(next: string): void {
      forget();
      say({ message: `${NO_NAME} ${next}` });
    },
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

/** Asks for declarations, and tells the answer unless it was dropped. */
function useNewestAnswer(
  host: Host,
  onAnswer: (asked: Asked, reply: Reply<Found[]>) => void,
) {
  const [asked, setAsked] = useState<Asked>();
  const tell = useEffectEvent(onAnswer);
  useEffect(() => {
    if (!asked) return;
    let isNewest = true;
    const { place, found } = asked;
    const answer = found
      ? Promise.resolve({ ok: true as const, value: found })
      : declarationsOf(host).declarationOf(place);
    answer.then((reply) => isNewest && tell(asked, reply));
    return () => {
      isNewest = false;
    };
  }, [host, asked]);
  return { ask: setAsked, drop: () => setAsked(undefined) };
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
