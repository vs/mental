import { type Extension, StateEffect, StateField } from "@codemirror/state";
import {
  closeHoverTooltips,
  EditorView,
  hasHoverTooltips,
  hoverTooltip,
  keymap,
  showTooltip,
  type Tooltip,
  type TooltipView,
  tooltips,
  ViewPlugin,
} from "@codemirror/view";
import type { Reply } from "../host/contract.ts";
import { measureNow } from "./measure-now.ts";
import { type Name, nameAt } from "./names.ts";

const HOVER_MS = 300;

const NO_NAME =
  "There is no name at the cursor. Put the cursor on a name, then press ⌘I to see its signature.";

const MODIFIERS = ["Shift", "Control", "Alt", "Meta", "CapsLock"];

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
 * ⌘I shows that of the name at the cursor, or says why there is none.
 */
export function signatures(actions: () => SignatureActions): Extension {
  const pointer: Pointer = { isOver: false };
  /** Where ⌘I scrolled to, until the view tells of it. */
  let ownScroll: number | undefined;

  function putAway(view: EditorView): void {
    pointer.awaited = undefined;
    pointer.isOver = true;
    if (hasHoverTooltips(view.state) || view.state.field(askedByKey)) {
      view.dispatch({ effects: [closeHoverTooltips, setAsked.of(null)] });
    }
  }

  function onScroll(view: EditorView): void {
    const isOwn = view.scrollDOM.scrollTop === ownScroll;
    ownScroll = undefined;
    if (!isOwn) putAway(view);
  }

  function run(view: EditorView): boolean {
    askAtCursor(view, actions());
    ownScroll = view.scrollDOM.scrollTop;
    return true;
  }

  return [
    askedByKey,
    signatureUnder(pointer, actions),
    keymap.of([{ key: "Meta-i", run }]),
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
}

function signatureUnder(
  pointer: Pointer,
  actions: () => SignatureActions,
): Extension {
  return hoverTooltip(
    async ({ state }, position, side) => {
      const isQuiet =
        pointer.isOver || state.field(askedByKey) || !actions().isServerReady();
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
  } else sayAtCursor(view, asked, { text: NO_NAME, kind: "words" });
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
  putAway: (view: EditorView) => void,
  onScroll: (view: EditorView) => void,
) {
  const listening = new AbortController();
  const { signal } = listening;
  const everywhere = { signal, capture: true };
  const isInTooltip = (node: Node | null) =>
    view.dom.querySelector(".cm-tooltip")?.contains(node);
  document.addEventListener(
    "keydown",
    ({ key, metaKey }) => {
      const isCopying =
        metaKey &&
        key.toLowerCase() === "c" &&
        isInTooltip((getSelection() as Selection).anchorNode);
      if (!MODIFIERS.includes(key) && !isCopying) putAway(view);
    },
    everywhere,
  );
  document.addEventListener(
    "mousedown",
    ({ target }) => {
      if (!isInTooltip(target as Node)) putAway(view);
    },
    everywhere,
  );
  view.scrollDOM.addEventListener("scroll", () => onScroll(view), { signal });
  view.dom.addEventListener(
    "mouseleave",
    () => {
      if (!view.state.field(askedByKey)) putAway(view);
    },
    { signal },
  );
  return { destroy: () => listening.abort() };
}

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
