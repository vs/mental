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
  type KnownLink,
  type Name,
  type NameActions,
  nameUnder,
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
interface Pointed extends KnownLink {
  name: Name;
  /** Stays from an answer that is outdated until the next one is there. */
  isLink: boolean;
  isAsked?: true;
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
    jumpOnPress(actions, (view, name) => view.plugin(links)?.linkAt(name)),
  ];
}

function linksIn(view: EditorView, actions: () => NameLinkActions) {
  let linked: Name | undefined;
  const pointer = pointerIn(view);
  const pointed = pointedName(actions, pointer.isFollowing, draw);

  /** The browser makes no click of a press whose text was drawn anew. */
  function draw(): void {
    if (pointer.isDown()) return;
    const at = pointer.isFollowing() ? pointed.current() : undefined;
    const next = at?.isLink ? at.name : undefined;
    if (next === linked) return;
    linked = next;
    view.dispatch({});
  }

  const stop = listen(view, actions().onOutdated, {
    hold(event) {
      pointer.hold(event);
      if (pointer.isFollowing()) pointed.moveTo(pointer.name());
      draw();
    },
    keepHeld: pointer.hold,
    letGo() {
      pointer.letGo();
      draw();
    },
    point: pointer.point,
    drop() {
      pointed.forget();
      draw();
    },
    askAgain() {
      pointed.askAgain(pointer.name());
      draw();
    },
  });

  return {
    linked: () => linked,
    linkAt({ from }: Name): KnownLink | undefined {
      const at = pointed.current();
      return at?.isLink && at.name.from === from ? at : undefined;
    },
    update({ docChanged, selectionSet }: ViewUpdate): void {
      if (!docChanged && !selectionSet) return;
      pointed.forget();
      linked = undefined;
      if (!docChanged) return;
      view.requestMeasure({ read: () => pointed.askAgain(pointer.name()) });
    },
    destroy(): void {
      stop();
      pointed.forget();
    },
  };
}

/** The pointer in the source, and whether the key that follows a name is held. */
function pointerIn(view: EditorView) {
  let last: MouseEvent | undefined;
  let isHeld = false;
  return {
    /** With its last event in the source, or none once it left. */
    point(event: MouseEvent | undefined): void {
      last = event;
    },
    hold(event: MouseEvent | KeyboardEvent): void {
      isHeld =
        isFollowing(event) &&
        last?.buttons === 0 &&
        document.hasFocus() &&
        !isMenuOpen();
    },
    letGo(): void {
      isHeld = false;
    },
    isFollowing: () => isHeld,
    isDown: () => last?.buttons === 1,
    /** Looking for it takes long on a very long line. */
    name: () => (isHeld && last ? nameUnder(view, last)?.name : undefined),
  };
}

/** Asks where a name is declared, once for as long as the pointer is on it. */
function pointedName(
  actions: () => NameLinkActions,
  isHeld: () => boolean,
  onAnswer: () => void,
) {
  const inTurn = oneAtATime();
  let pointed: Pointed | undefined;

  function forget(): void {
    pointed = undefined;
  }

  function askSoon(asked: Pointed): void {
    pointed = asked;
    setTimeout(() => inTurn("newest", () => ask(asked)), WAIT_MS);
  }

  async function ask(asked: Pointed): Promise<void> {
    if (pointed !== asked) return;
    if (isHeld() && actions().isServerReady()) {
      asked.isAsked = true;
      const reply = await actions().declarationOf(asked.name);
      if (reply.ok && reply.value.length > 0) asked.found = reply.value;
      asked.isLink = asked.found !== undefined;
    } else forget();
    onAnswer();
  }

  return {
    forget,
    current: () => pointed,
    moveTo(name: Name | undefined): void {
      if (name?.from === pointed?.name.from) return;
      forget();
      if (name) askSoon({ name, isLink: false });
    },
    /** Once for all the changes that come before the question does. */
    askAgain(name: Name | undefined): void {
      if (!name) forget();
      else if (!pointed || pointed.isAsked) {
        askSoon({ name, isLink: pointed?.isLink === true });
      }
    },
  };
}

interface Hearing {
  /** With an event that says which keys are held. */
  hold: (event: MouseEvent | KeyboardEvent) => void;
  /** The same, but asks nothing. */
  keepHeld: (event: MouseEvent) => void;
  letGo: () => void;
  point: (to: MouseEvent | undefined) => void;
  drop: () => void;
  askAgain: () => void;
}

/** Hears of the pointer, of the key, and of all that ends a link. */
function listen(
  view: EditorView,
  onOutdated: NameLinkActions["onOutdated"],
  { hold, keepHeld, letGo, point, drop, askAgain }: Hearing,
): () => void {
  const listening = new AbortController();
  const { signal } = listening;
  const everywhere = { signal, capture: true };
  const { contentDOM, scrollDOM } = view;
  for (const type of ["mousemove", "mousedown"] as const) {
    contentDOM.addEventListener(
      type,
      (event) => {
        point(event);
        hold(event);
      },
      { signal },
    );
  }
  contentDOM.addEventListener(
    "mouseup",
    (event) => {
      point(event);
      const { selection } = view.state;
      // The browser's click comes first. One that follows a name moves the
      // cursor, which drops the answer until the pointer moves again.
      setTimeout(() => {
        if (signal.aborted) return;
        if (view.state.selection === selection) hold(event);
        else keepHeld(event);
      });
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
  signal.addEventListener("abort", onOutdated(askAgain));
  return () => listening.abort();
}
