import { FolderSymlink } from "lucide-react";
import {
  Fragment,
  type RefObject,
  useId,
  useLayoutEffect,
  useRef,
} from "react";
import type { Library, Params, Reply, Repository } from "../host/contract.ts";
import { visiblePath, visibleText } from "../host/visible-text.ts";
import { onFirstClick } from "./first-click.ts";
import { useRestoreLostFocusAfter } from "./lost-focus.ts";
import { type OutsideLibrary, outsideLibraries } from "./state/libraries.ts";

/** Gives nothing if it asked nothing, since something else is under way. */
export type AddLibrary = (
  asked: Params<"workspace.addLibrary">,
) => Promise<Reply<Repository>> | undefined;

/** The libraries whose folders the app reads only once they are added. */
export function OutsideLibraries(props: {
  found: Library[];
  repository: Repository;
  repositories: Repository[];
  onAddLibrary: AddLibrary;
  onRefused: () => void;
  onLead: (to: Repository) => void;
  focusAfterwards: RefObject<HTMLElement | null>;
}) {
  const { repository, repositories, onLead } = props;
  const adding = useRef<string>(undefined);
  const outside = outsideLibraries(props.found, repositories);

  // Before the focus that the pressed button took with it goes elsewhere.
  useLayoutEffect(() => {
    const added = repositories.find(({ path }) => path === adding.current);
    if (!added) return;
    adding.current = undefined;
    if (document.activeElement === document.body) onLead(added);
  });

  async function add({ name, localPath }: OutsideLibrary): Promise<void> {
    const reply = props.onAddLibrary({
      repository: repository.id,
      library: name,
      path: localPath,
    });
    if (!reply) return;
    adding.current = localPath;
    if ((await reply).ok) return;
    adding.current = undefined;
    props.onRefused();
  }

  if (outside.length === 0) return null;
  return (
    <ul
      aria-label={`Libraries of ${repository.name} from outside the workspace`}
    >
      {outside.map((library) => (
        <OutsideEntry
          key={library.localPath}
          library={library}
          onAdd={() => add(library)}
          focusAfterwards={props.focusAfterwards}
        />
      ))}
    </ul>
  );
}

function OutsideEntry(props: {
  library: OutsideLibrary;
  onAdd: () => void;
  focusAfterwards: RefObject<HTMLElement | null>;
}) {
  const { name, version, localPath } = props.library;
  const pathId = useId();
  useRestoreLostFocusAfter(true, props.focusAfterwards);
  return (
    <li className="unlisted outside-library">
      <FolderSymlink size={15} />
      <p>
        {visibleText(`${name} ${version}`)} comes from a folder outside the
        workspace:
      </p>
      <p id={pathId} className="folder-path" dir="ltr">
        <PathInOrder path={localPath} />
      </p>
      <button
        type="button"
        aria-label={`Add to the workspace: ${visibleText(name)}`}
        aria-describedby={pathId}
        onClick={onFirstClick(props.onAdd)}
      >
        Add to the workspace
      </button>
    </li>
  );
}

/** Its folders from left to right, also with names from right to left. */
function PathInOrder({ path }: { path: string }) {
  const [first, ...folders] = visiblePath(path).split("/");
  return (
    <>
      {first}
      {folders.map((folder, at) => (
        <Fragment key={folders.slice(0, at + 1).join("/")}>
          /<bdi>{folder}</bdi>
        </Fragment>
      ))}
    </>
  );
}
