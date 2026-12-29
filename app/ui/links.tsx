import { Link } from "lucide-react";
import { type RefObject, useEffect, useEffectEvent, useRef } from "react";
import type {
  Host,
  Links,
  Payload,
  Repository,
  Workspace,
} from "../host/contract.ts";
import { useAnswers } from "./answers.ts";
import { useRestoreLostFocusAfter } from "./lost-focus.ts";
import { Problem } from "./problem.tsx";
import { changesLibraries } from "./state/libraries.ts";

/**
 * The links of the workspace shown, found again when it changes or a file that
 * names dependencies does.
 */
export function useLinks(host: Host, shown: Workspace | undefined) {
  const { answers, ask } = useAnswers<Links>(sameLinks);
  const foundFor = useRef<string>(undefined);

  function find(): void {
    if (!shown) return;
    const { id: workspace } = shown;
    ask(workspace, () => host.request("links.list", { workspace }));
  }
  const findAgain = useEffectEvent(find);
  useEffect(() => {
    const now = JSON.stringify(shown);
    if (now === foundFor.current) return;
    foundFor.current = now;
    findAgain();
  }, [shown]);

  const followChange = useEffectEvent(
    ({ repository, paths }: Payload<"files.changed">) => {
      const isShown = shown?.repositories.some(({ id }) => id === repository);
      if (isShown && paths.some(changesLibraries)) find();
    },
  );
  useEffect(
    () => host.on("files.changed", (change) => followChange(change)),
    [host],
  );

  return { answer: shown && answers.get(shown.id), find };
}

export type WorkspaceLinks = ReturnType<typeof useLinks>;

/** Below its files, where links that come late don't move a file. */
export function RepositoryLinks(props: {
  links: WorkspaceLinks;
  repository: Repository;
  /** All of the workspace. */
  repositories: Repository[];
  open: boolean;
  onLead: (to: Repository) => void;
  /** What takes the focus once a link that has it is gone. */
  focusAfterwards: RefObject<HTMLElement | null>;
}) {
  const { links, repository, repositories, open } = props;
  const { id, name, languages, trusted } = repository;
  const { answer } = links;
  const found = answer?.value?.found.filter(({ from }) => from === id) ?? [];
  const problems = answer?.value?.problems ?? [];
  const shown = repositories.filter((other) =>
    found.some(({ to }) => to === other.id),
  );
  return (
    <>
      <div role="status">
        {open && !answer && <p className="no-files">Finding links</p>}
      </div>
      {open && shown.length > 0 && (
        <ul className="links" aria-label={`Links of ${name}`}>
          {shown.map((to) => (
            <li key={to.id}>
              <RepositoryLink {...props} to={to} />
            </li>
          ))}
        </ul>
      )}
      {open && !trusted && languages.includes("rust") && (
        <p className="no-files">
          Its Rust links show once you trust it, under Libraries.
        </p>
      )}
      {problems
        .filter(({ repository }) => repository === id)
        .map(({ message, command }) => (
          <Problem key={message} message={message} command={command} />
        ))}
    </>
  );
}

function RepositoryLink(props: {
  to: Repository;
  onLead: (to: Repository) => void;
  focusAfterwards: RefObject<HTMLElement | null>;
}) {
  const { to, onLead, focusAfterwards } = props;
  useRestoreLostFocusAfter(true, focusAfterwards);
  return (
    <button
      type="button"
      className="repository-link"
      title={to.path}
      aria-label={`${to.name}, linked repository`}
      onClick={() => onLead(to)}
    >
      <Link size={14} />
      <span>{to.name}</span>
    </button>
  );
}

/** Why the links of the whole workspace can't be found. */
export function LinksProblem({ links }: { links: WorkspaceLinks }) {
  const { answer, find } = links;
  if (!answer?.error) return null;
  return (
    <Problem
      message={answer.error.message}
      buttons={[{ label: "Find links again", onClick: find }]}
    />
  );
}

function sameLinks(one: Links, other: Links): boolean {
  return JSON.stringify(one) === JSON.stringify(other);
}
