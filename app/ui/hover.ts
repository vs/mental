import { type Extension, StateEffect, StateField } from "@codemirror/state";
import {
  closeHoverTooltips,
  EditorView,
  hasHoverTooltips,
  hoverTooltip,
  showTooltip,
  type Tooltip,
  type TooltipView,
  tooltips,
  ViewPlugin,
} from "@codemirror/view";
import type { Reply } from "../host/contract.ts";
import { SIGNATURE_KEYS } from "./commands.ts";
import { MODIFIERS } from "./last-input.ts";
import { measureNow } from "./measure-now.ts";
import { isMenuOpen, whenMenuOpens } from "./menu.tsx";
import { isFollowing, type Name, nameAt } from "./names.ts";
import { shortcutText } from "./shortcuts.ts";

const HOVER_MS = 300;

const noName = () =>
  `There is no name at the cursor. Put the cursor on a name, then press ${shortcutText({ keys: SIGNATURE_KEYS })} to see its signature.`;

const SCROLL_BY: Partial<Record<string, number>> = {
  ArrowUp: -60,
  ArrowDown: 60,
};

export interface SignatureActions {
  isServerReady: () => boolean;
  signatureOf: (name: Name) => Promise<Reply<string | null>>;
}

/** What is said of the name at the cursor, once it is known. */
interface AskedByKey {
  at: number;
  answer?: Answer;
}

interface Answer {
  text: string;
  kind: "signature" | "words";
}

const setAsked = StateEffect.define<AskedByKey | null>();

const askedByKey = StateField.define<AskedByKey | null>({
  create: () => null,
  update(asked, { docChanged, effects, selection }) {
    for (const effect of effects) if (effect.is(setAsked)) return effect.value;
    return docChanged || selection ? null : asked;
  },
  provide: (field) => showTooltip.from(field, tooltipOf),
});

/** What the pointer rests on, and whether that still counts. */
interface Pointer {
  awaited?: Name | undefined;
  /** Something ended the hover, and the pointer hasn't moved since. */
  isOver: boolean;
}

/**
 * Shows the signature of the name that the pointer rests on, or says nothing.
 * Asked at the cursor, it says why there is none.
 */
export function signatures(actions: () => SignatureActions) {
  const pointer: Pointer = { isOver: false };
  /** Where the question at the cursor scrolled to, until the view tells of it. */
  let ownScroll: number | undefined;

  /** Says whether there was anything to put away. */
  function putAway(view: EditorView): boolean {
    pointer.awaited = undefined;
    pointer.isOver = true;
    const isAny = hasHoverTooltips(view.state) || isAsked(view);
    if (isAny) {
      view.dispatch({ effects: [closeHoverTooltips, setAsked.of(null)] });
    }
    return isAny;
  }

  function onScroll(view: EditorView): void {
    const isOwn = view.scrollDOM.scrollTop === ownScroll;
    ownScroll = undefined;
    if (!isOwn) putAway(view);
  }

  function showAtCursor(view: EditorView): void {
    view.focus();
    askAtCursor(view, actions());
    ownScroll = view.scrollDOM.scrollTop;
  }

  const shown: Extension = [
    askedByKey,
    signatureUnder(pointer, actions),
    tooltips({
      tooltipSpace: ({ scrollDOM }) => scrollDOM.getBoundingClientRect(),
    }),
    ViewPlugin.define((view) => endings(view, putAway, onScroll)),
    EditorView.domEventObservers({
      mousemove() {
        pointer.isOver = false;
      },
    }),
  ];
  return { shown, showAtCursor };
}

function signatureUnder(
  pointer: Pointer,
  actions: () => SignatureActions,
): Extension {
  return hoverTooltip(
    async ({ state }, position, side) => {
      const isQuiet =
        pointer.isOver ||
        isMenuOpen() ||
        state.field(askedByKey) ||
        !actions().isServerReady();
      const name = isQuiet ? undefined : nameAt(state, position, side);
      pointer.awaited = name;
      if (!name) return null;
      const reply = await actions().signatureOf(name);
      if (!reply.ok || !reply.value || pointer.awaited !== name) return null;
      const text = reply.value;
      return {
        pos: name.from,
        end: name.to,
        above: true,
        create: (view) => showAnswer(view, { text, kind: "signature" }),
      };
    },
    { hoverTime: HOVER_MS, hideOnChange: true },
  );
}

function askAtCursor(
  view: EditorView,
  { signatureOf }: SignatureActions,
): void {
  const { head } = view.state.selection.main;
  const name = nameAt(view.state, head, 0);
  const asked = { at: name?.from ?? head };
  view.dispatch({
    effects: [setAsked.of(asked), EditorView.scrollIntoView(head)],
  });
  measureNow(view);
  if (name) {
    signatureOf(name).then((reply) =>
      sayAtCursor(view, asked, answerOf(name, reply)),
    );
  } else sayAtCursor(view, asked, { text: noName(), kind: "words" });
}

function answerOf(name: Name, reply: Reply<string | null>): Answer {
  if (!reply.ok) return { text: reply.error.message, kind: "words" };
  if (reply.value) return { text: reply.value, kind: "signature" };
  return { text: `No signature found for ${name.text}.`, kind: "words" };
}

/** Unless something ended the question since. */
function sayAtCursor(
  view: EditorView,
  asked: AskedByKey,
  answer: Answer,
): void {
  if (view.state.field(askedByKey) !== asked) return;
  view.dispatch({
    effects: [
      setAsked.of({ ...asked, answer }),
      EditorView.announce.of(answer.text),
    ],
  });
}

function tooltipOf(asked: AskedByKey | null): Tooltip | null {
  const answer = asked?.answer;
  if (!answer) return null;
  return {
    pos: asked.at,
    above: true,
    create(view) {
      const dom = document.createElement("div");
      dom.append(showAnswer(view, answer).dom);
      return { dom };
    },
  };
}

/** All that ends a hover, and is no move of the pointer inside the source. */
function endings(
  view: EditorView,
  putAway: (view: EditorView) => boolean,
  onScroll: (view: EditorView) => void,
) {
  const listening = new AbortController();
  const { signal } = listening;
  const everywhere = { signal, capture: true };
  document.addEventListener(
    "keydown",
    (event) => {
      const isDone =
        scrollAsked(view, event) ||
        (!keepsOpen(view, event) && putAway(view) && event.key === "Escape");
      if (!isDone) return;
      event.preventDefault();
      event.stopPropagation();
    },
    everywhere,
  );
  document.addEventListener(
    "mousedown",
    ({ target }) => {
      if (!isInTooltip(view, target as Node)) putAway(view);
    },
    everywhere,
  );
  whenMenuOpens(() => putAway(view), signal);
  view.scrollDOM.addEventListener("scroll", () => onScroll(view), { signal });
  view.dom.addEventListener(
    "mouseleave",
    () => {
      if (!isAsked(view)) putAway(view);
    },
    { signal },
  );
  return { destroy: () => listening.abort() };
}

/** A key that is held since it asked, one alone, and a copy of the signature. */
function keepsOpen(view: EditorView, event: KeyboardEvent): boolean {
  const { key, repeat } = event;
  if (MODIFIERS.includes(key) || (repeat && isAsked(view))) return true;
  const isCopy = isFollowing(event) && key.toLowerCase() === "c";
  return isCopy && isInTooltip(view, (getSelection() as Selection).anchorNode);
}

/** Scrolls what was asked for by key, if it is too long to be seen whole. */
function scrollAsked(view: EditorView, event: KeyboardEvent): boolean {
  const { key, altKey, ctrlKey, metaKey, shiftKey } = event;
  const top = SCROLL_BY[key];
  const box = isAsked(view) && view.dom.querySelector(".answer");
  if (!top || !box || [altKey, ctrlKey, metaKey, shiftKey].includes(true)) {
    return false;
  }
  const overflows = box.scrollHeight > box.clientHeight;
  if (overflows) box.scrollBy({ top });
  return overflows;
}

const isAsked = (view: EditorView) => view.state.field(askedByKey) !== null;

const isInTooltip = (view: EditorView, node: Node | null) =>
  view.dom.querySelector(".cm-tooltip")?.contains(node) === true;

function showAnswer(
  { scrollDOM }: EditorView,
  { text, kind }: Answer,
): TooltipView {
  const dom = document.createElement("div");
  dom.role = "tooltip";
  dom.className = `answer ${kind}`;
  dom.style.maxWidth = `min(72ch, ${scrollDOM.clientWidth}px)`;
  dom.textContent = text;
  return { dom };
}
