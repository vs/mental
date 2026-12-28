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
/** How long an answer can take before that is said, and until a new try. */
const PATIENCE_MS = 2_000;
const NOT_YET =
  "The app can't tell yet which files were open here. It brings them back once it can, and until then it saves nothing that you open here. If a disk or a network volume doesn't answer, connect it again.";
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
  const [lateIn, setLateIn] = useState<ReadonlySet<string>>(new Set());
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
    const isAtStart = asked.current.size === 1 && !lateIn.has(id);
    const sourceHasFocus = state.sourceHasFocus && isAtStart;
    act.restore(id, restored({ ...state, sourceHasFocus }));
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
      const state = await stateOf(host, id, (why) => {
        say(id, why);
        setLateIn((held) => new Set(held).add(id));
      });
      if (!state) return;
      setNotices((held) => without(held, id));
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
    /** What was open may still come at any moment. */
    isAwaited: !isRestored && !lateIn.has(workspace ?? ""),
    changed,
    notice: notices.get(workspace ?? ""),
    closeNotice: () => setNotices((held) => without(held, workspace)),
  };
}

const without = (
  notices: ReadonlyMap<string, string>,
  workspace: string | undefined,
) => new Map([...notices].filter(([id]) => id !== workspace));

/**
 * Asks until there is an answer, or a workspace that is empty for now would be
 * saved over what it had open. Nothing for a workspace that was removed.
 * `tell` hears each reason to wait once.
 */
async function stateOf(
  host: Host,
  workspace: string,
  tell: (why: string) => void,
): Promise<ViewState | undefined> {
  let told: string | undefined;
  const slow = setTimeout(() => tell(NOT_YET), PATIENCE_MS);
  for (;;) {
    const reply = await host
      .request("view.read", { workspace })
      .catch(brokenOff);
    clearTimeout(slow);
    if (reply.ok) return reply.value ?? nothingOpen;
    const { category, message } = reply.error;
    if (message !== told) tell(message);
    told = message;
    if (category === "not-found") return undefined;
    await new Promise((resolve) => setTimeout(resolve, PATIENCE_MS));
  }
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
  /** What was sent last, as text, which is empty if it was refused. */
  const [held] = useState(() => new Map<string, { text: string }>());

  function send(workspace: string, state: ViewState): void {
    const sent = { text: JSON.stringify(state) };
    held.set(workspace, sent);
    const sendAgain = () => {
      if (held.get(workspace) === sent) send(workspace, state);
    };
    host
      .request("view.save", { workspace, state })
      .catch(brokenOff)
      .then((reply) => {
        if (reply.ok) return;
        sent.text = "";
        const isRemoved = reply.error.category === "not-found";
        if (!isRemoved) setTimeout(sendAgain, PATIENCE_MS);
      });
  }

  function save(): void {
    clearTimeout(timer.current);
    timer.current = undefined;
    if (!latest.current) return;
    const { workspace, view } = latest.current;
    const state = viewStateOf(view);
    if (JSON.stringify(state) === held.get(workspace)?.text) return;
    send(workspace, state);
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
      held.set(workspace, { text: JSON.stringify(state) });
    },
  };
}
