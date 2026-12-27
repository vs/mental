import type { Extension } from "@codemirror/state";
import {
  Decoration,
  type EditorView,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";
import type { Found, Reply } from "../host/contract.ts";
import { MODIFIERS } from "./last-input.ts";
import { isMenuOpen, whenMenuOpens } from "./menu.tsx";
import {
  isFollowing,
  jumpOnPress,
  type Name,
  type NameActions,
  nameUnder,
  type Point,
} from "./names.ts";
import { oneAtATime } from "./state/one-at-a-time.ts";

/** A pointer that only passes over a name leaves it sooner. */
const WAIT_MS = 100;

const link = Decoration.mark({ class: "cm-name-link" });

export interface NameLinkActions {
  isServerReady: () => boolean;
  declarationOf: (name: Name) => Promise<Reply<Found[]>>;
  /** Tells when an answer can be wrong by now. Returns what stops that. */
  onOutdated: (act: () => void) => () => void;
}

/** The name that the pointer is on, and where it is declared, once known. */
interface Pointed {
  name: Name;
  found?: Found[];
}

/**
 * Shows the name under the pointer as a link while the key that follows it is
 * held, if it is declared anywhere. If not it says nothing: the click does.
 */
export function nameLinks(
  actions: () => NameLinkActions & NameActions,
): Extension {
  const links = ViewPlugin.define((view) => linksIn(view, actions), {
    decorations: ({ linked }) => {
      const name = linked();
      return name
        ? Decoration.set(link.range(name.from, name.to))
        : Decoration.none;
    },
  });
  return [
    links,
    jumpOnPress(actions, (view, name) => view.plugin(links)?.foundOf(name)),
  ];
}

function linksIn(view: EditorView, actions: () => NameLinkActions) {
  let pointer: Point | undefined;
  let isHeld = false;
  let linked: Name | undefined;
  const pointed = pointedName(actions, () => isHeld, draw);

  function draw(): void {
    const next = isHeld ? pointed.declared()?.name : undefined;
    if (next === linked) return;
    linked = next;
    view.dispatch({});
  }

  function drop(): void {
    pointed.forget();
    draw();
  }

  const stop = listen(view, actions().onOutdated, {
    hold(event) {
      isHeld = isFollowing(event) && document.hasFocus() && !isMenuOpen();
      // Looking for the name takes long on a very long line.
      if (isHeld) pointed.moveTo(pointer && nameUnder(view, pointer)?.name);
      draw();
    },
    letGo() {
      isHeld = false;
      draw();
    },
    point(to) {
      pointer = to;
    },
    drop,
  });

  return {
    linked: () => linked,
    foundOf({ from }: Name): Found[] | undefined {
      const declared = pointed.declared();
      return declared?.name.from === from ? declared.found : undefined;
    },
    update({ docChanged, selectionSet }: ViewUpdate): void {
      if (!docChanged && !selectionSet) return;
      pointed.forget();
      linked = undefined;
    },
    destroy(): void {
      stop();
      pointed.forget();
    },
  };
}

/** Asks where a name is declared, once for as long as the pointer is on it. */
function pointedName(
  actions: () => NameLinkActions,
  isHeld: () => boolean,
  onFound: () => void,
) {
  const inTurn = oneAtATime();
  let pointed: Pointed | undefined;

  function forget(): void {
    pointed = undefined;
  }

  async function ask(asked: Pointed): Promise<void> {
    if (pointed !== asked) return;
    if (!isHeld()) {
      forget();
      return;
    }
    const reply = await actions().declarationOf(asked.name);
    if (!reply.ok || reply.value.length === 0) return;
    asked.found = reply.value;
    onFound();
  }

  return {
    forget,
    declared: () => (pointed?.found ? pointed : undefined),
    moveTo(name: Name | undefined): void {
      if (name?.from !== pointed?.name.from) forget();
      if (!name || pointed || !isHeld() || !actions().isServerReady()) return;
      const asked: Pointed = { name };
      pointed = asked;
      setTimeout(() => inTurn("newest", () => ask(asked)), WAIT_MS);
    },
  };
}

interface Hearing {
  /** With an event that says which keys are held. */
  hold: (event: MouseEvent | KeyboardEvent) => void;
  letGo: () => void;
  point: (to: Point | undefined) => void;
  drop: () => void;
}

/** Hears of the pointer, of the key, and of all that ends a link. */
function listen(
  view: EditorView,
  onOutdated: NameLinkActions["onOutdated"],
  { hold, letGo, point, drop }: Hearing,
): () => void {
  const listening = new AbortController();
  const { signal } = listening;
  const everywhere = { signal, capture: true };
  const { contentDOM, scrollDOM } = view;
  contentDOM.addEventListener(
    "mousemove",
    (event) => {
      point(event);
      hold(event);
    },
    { signal },
  );
  contentDOM.addEventListener(
    "mouseleave",
    () => {
      point(undefined);
      drop();
    },
    { signal },
  );
  scrollDOM.addEventListener("scroll", drop, { signal });
  document.addEventListener(
    "keydown",
    (event) => (MODIFIERS.includes(event.key) ? hold(event) : letGo()),
    everywhere,
  );
  document.addEventListener(
    "keyup",
    (event) => {
      if (!isFollowing(event)) letGo();
    },
    everywhere,
  );
  // The key can be let go in another window, which this one doesn't hear.
  addEventListener("blur", letGo, { signal });
  whenMenuOpens(letGo, signal);
  signal.addEventListener("abort", onOutdated(drop));
  return () => listening.abort();
}
