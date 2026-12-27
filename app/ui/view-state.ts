import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { Host, OpenFile, ViewState } from "../host/contract.ts";
import { brokenOff } from "./answers.ts";
import { fileName, tabId } from "./state/tabs.ts";
import {
  nothingOpen,
  type Restored,
  restored,
  type View,
  viewStateOf,
} from "./state/view-state.ts";

/** With its write, a change is on the disk within about a second. */
const SAVE_DELAY_MS = 750;
const MOST_NAMED = 3;

/**
 * Restores what each workspace had open when it first shows. Saves it after
 * each change, before another workspace shows and before the page goes.
 */
export function useViewState(
  host: Host,
  workspace: string | undefined,
  view: View,
  act: {
    restore: (workspace: string, before: Restored) => void;
    keepFiles: (isKept: (file: OpenFile) => boolean) => void;
  },
) {
  const [restoredIn, setRestoredIn] = useState<ReadonlySet<string>>(new Set());
  const [notices, setNotices] = useState<ReadonlyMap<string, string>>(
    new Map(),
  );
  const asked = useRef(new Set<string>());
  const isRestored = workspace !== undefined && restoredIn.has(workspace);
  const { changed, holdsAlready } = useSaving(
    host,
    isRestored ? { workspace, view } : undefined,
  );

  const show = useEffectEvent((id: string, state: ViewState) => {
    holdsAlready(id, state);
    act.restore(id, restored(state));
    setRestoredIn((held) => new Set(held).add(id));
  });
  const leaveOut = useEffectEvent((files: OpenFile[]) => {
    const gone = new Set(files.map(tabId));
    act.keepFiles((file) => !gone.has(tabId(file)));
  });
  useEffect(() => {
    if (workspace === undefined || asked.current.has(workspace)) return;
    asked.current.add(workspace);
    const say = (id: string, message: string) =>
      setNotices((held) => new Map(held).set(id, message));

    async function restoreIn(id: string): Promise<void> {
      const reply = await host
        .request("view.read", { workspace: id })
        .catch(brokenOff);
      if (!reply.ok) say(id, reply.error.message);
      const state = (reply.ok && reply.value) || nothingOpen;
      show(id, state);
      const gone = await goneFrom(host, state);
      if (gone.length === 0) return;
      leaveOut(gone);
      const tabs = gone.filter((file) =>
        state.tabs.some((tab) => tabId(tab) === tabId(file)),
      );
      if (tabs.length > 0) say(id, leftOut(tabs));
    }
    void restoreIn(workspace);
  }, [host, workspace]);

  return {
    isRestored,
    changed,
    notice: notices.get(workspace ?? ""),
    closeNotice: () =>
      setNotices(
        (held) => new Map([...held].filter(([id]) => id !== workspace)),
      ),
  };
}

/** Each file once. If that can't be told, none is gone: a tab says why. */
async function goneFrom(
  host: Host,
  { tabs, history }: ViewState,
): Promise<OpenFile[]> {
  const files = new Map(
    [...tabs, ...history.places].map(({ repository, path }) => [
      tabId({ repository, path }),
      { repository, path },
    ]),
  );
  if (files.size === 0) return [];
  const reply = await host
    .request("files.gone", { files: [...files.values()] })
    .catch(brokenOff);
  return reply.ok ? reply.value : [];
}

function leftOut(files: OpenFile[]): string {
  const names = files.slice(0, MOST_NAMED).map(({ path }) => fileName(path));
  const others = files.length - names.length;
  const list = [...names, ...(others > 0 ? [`${others} more`] : [])].join(", ");
  return files.length === 1
    ? `${list} was open here, but it can't be found any more. Its tab was left out.`
    : `These files were open here, but they can't be found any more: ${list}. Their tabs were left out.`;
}

interface Shown {
  workspace: string;
  view: View;
}

/** `shown` is nothing until its state is restored, which a save would undo. */
function useSaving(host: Host, shown: Shown | undefined) {
  const latest = useRef<Shown>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** What the desktop part holds, as text. */
  const [held] = useState(() => new Map<string, string>());

  function save(): void {
    clearTimeout(timer.current);
    timer.current = undefined;
    if (!latest.current) return;
    const { workspace, view } = latest.current;
    const state = viewStateOf(view);
    const text = JSON.stringify(state);
    if (text === held.get(workspace)) return;
    held.set(workspace, text);
    host
      .request("view.save", { workspace, state })
      .catch(brokenOff)
      .then((reply) => {
        // So that the next change sends it again.
        if (!reply.ok) held.delete(workspace);
      });
  }

  function changed(): void {
    timer.current ??= setTimeout(save, SAVE_DELAY_MS);
  }

  const follow = useEffectEvent(() => {
    if (latest.current?.workspace !== shown?.workspace) save();
    latest.current = shown;
    changed();
  });
  useEffect(() => follow());
  const saveLast = useEffectEvent(save);
  useEffect(() => {
    const onHide = () => saveLast();
    window.addEventListener("pagehide", onHide);
    return () => window.removeEventListener("pagehide", onHide);
  }, []);

  return {
    changed,
    holdsAlready(workspace: string, state: ViewState): void {
      held.set(workspace, JSON.stringify(state));
    },
  };
}
