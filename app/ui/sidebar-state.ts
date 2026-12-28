import {
  type RefObject,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ViewState } from "../host/contract.ts";
import { isFocusGiven } from "./lost-focus.ts";

/** How long the lists asked for can hold back the place in the sidebar. */
const LISTS_LIMIT_MS = 5_000;
/** What a user does in the sidebar, before it scrolls. */
const USES = ["wheel", "pointerdown", "keydown", "focusin"];

export type SidebarState = ReturnType<typeof useSidebar>;

/** Whether the sidebar is shown and where it is scrolled to, by workspace. */
export function useSidebar(workspace: string) {
  const [shownIn, setShownIn] = useState<ReadonlyMap<string, boolean>>(
    new Map(),
  );
  const [topIn] = useState(() => new Map<string, number>());
  const [usedIn] = useState(() => new Set<string>());
  const whole = useRef<HTMLElement>(null);
  const repositories = useRef<HTMLUListElement>(null);
  const toggleButton = useRef<HTMLButtonElement>(null);
  const shown = shownIn.get(workspace) ?? true;

  function show(id: string, isShown: boolean): void {
    const hides = id === workspace && !isShown;
    if (hides && whole.current?.contains(document.activeElement)) {
      (toggleButton.current as HTMLButtonElement).focus();
    }
    setShownIn((held) => new Map(held).set(id, isShown));
  }

  return {
    shown,
    whole,
    repositories,
    toggleButton,
    /** What takes the focus when what had it is gone. */
    besidePage: [repositories, toggleButton],
    place: {
      /** Another one for a workspace, and for its state once that is there. */
      key: `${workspace} ${shownIn.has(workspace)}`,
      top: () => topIn.get(workspace) ?? 0,
      setTop: (top: number) => void topIn.set(workspace, top),
      use: () => void usedIn.add(workspace),
    },
    toggle(): void {
      usedIn.add(workspace);
      show(workspace, !shown);
    },
    /** A sidebar that was used since the start stays as it is. */
    restore(id: string, before: ViewState["sidebar"]): void {
      if (usedIn.has(id)) return;
      topIn.set(id, before.scrollTop);
      show(id, before.shown);
    },
  };
}

/** What is done with the place that has this key. */
interface Placing {
  key: string;
  does: "wait" | "follow" | "nothing";
}

/**
 * Scrolls the sidebar to its place once its lists are there, and follows it
 * from then on. What the user does in it first ends the wait, and so does the
 * limit. A place that isn't there is kept until the user uses the sidebar.
 */
export function useSidebarPlace(
  trees: RefObject<HTMLElement | null>,
  { place }: Pick<SidebarState, "place">,
  lists: { areAsked: boolean; areListed: boolean; areLinked: boolean },
  onChange: () => void,
): void {
  const { key } = place;
  const { areAsked, areListed, areLinked } = lists;
  const now = useRef<Placing>(undefined);

  const scroll = useEffectEvent(() => {
    (trees.current as HTMLElement).scrollTop = place.top();
  });
  const follow = useEffectEvent((scrolled: HTMLElement) => {
    if (now.current?.does !== "follow") return;
    place.setTop(scrolled.scrollTop);
    onChange();
  });
  const use = useEffectEvent((scrolled: HTMLElement) => {
    if (isFocusGiven()) return;
    place.use();
    now.current = { key, does: "follow" };
    follow(scrolled);
  });
  const settle = useEffectEvent((waiting: string) => {
    if (now.current?.does !== "wait") return;
    scroll();
    const { scrollTop } = trees.current as HTMLElement;
    const isThere = scrollTop > place.top() - 1;
    now.current = { key: waiting, does: isThere ? "follow" : "nothing" };
  });

  useLayoutEffect(() => {
    if (now.current?.key !== key) now.current = { key, does: "wait" };
    if (now.current.does !== "wait" || !areListed) return;
    if (areLinked) settle(key);
    else scroll();
  });
  useEffect(() => {
    if (!areAsked) return;
    const limit = setTimeout(() => settle(key), LISTS_LIMIT_MS);
    return () => clearTimeout(limit);
  }, [key, areAsked]);
  useEffect(() => {
    const scrolled = trees.current as HTMLElement;
    const onScroll = () => follow(scrolled);
    const onUse = () => use(scrolled);
    scrolled.addEventListener("scroll", onScroll);
    for (const each of USES) {
      scrolled.addEventListener(each, onUse, { passive: true });
    }
    return () => {
      scrolled.removeEventListener("scroll", onScroll);
      for (const each of USES) scrolled.removeEventListener(each, onUse);
    };
  }, [trees]);
}
