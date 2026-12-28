import { openSearchPanel, search, searchKeymap } from "@codemirror/search";
import {
  Compartment,
  EditorState,
  type Extension,
  type Text,
} from "@codemirror/state";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";
import {
  type Ref,
  type RefObject,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { FileContent } from "../host/contract.ts";
import type { Reader } from "./commands.ts";
import { highlighting } from "./highlight.ts";
import { type SignatureActions, signatures } from "./hover.ts";
import { measureNow } from "./measure-now.ts";
import { useRestoreLostFocusAfter } from "./lost-focus.ts";
import { type NameLinkActions, nameLinks } from "./name-links.ts";
import { NameMenu } from "./name-menu.tsx";
import {
  askAtCursor,
  type MenuActions,
  menuOnPress,
  type NameActions,
  type PressedName,
} from "./names.ts";
import type { Point, Spot } from "./state/history.ts";
import { fileName } from "./state/tabs.ts";
import {
  pointAt,
  positionAfter,
  positionOf,
  smallestChange,
} from "./state/text-change.ts";

export interface SourceViewProps {
  content: FileContent;
  /** Where the view opens. Later, the view keeps its own place. */
  spot: Spot;
  /** Where the newest jump went. The view goes there, also once it is open. */
  arrived: Spot | undefined;
  /** For the focus: the text, while there is one. */
  textRef: RefObject<HTMLElement | null>;
  readerRef: Ref<Reader>;
  actions: SourceActions;
}

export interface SourceActions
  extends SignatureActions,
    NameActions,
    NameLinkActions {
  /** `anchor` is the other end of the selection, if anything is selected. */
  onCursor: (head: Point, anchor: Point | undefined) => void;
  /** `topLine` is the line at the top, unless that is still where it was put. */
  onScroll: (scrollTop: number, topLine: number | undefined) => void;
  /** The user put the cursor elsewhere. */
  onMove: () => void;
}

/** A file's text, read-only, or why it isn't shown. */
export function SourceView({ content, ...view }: SourceViewProps) {
  switch (content.kind) {
    case "text":
      return <TextView content={content} {...view} />;
    case "too-large":
      return (
        <p className="no-source">
          This file has {content.bytes.toLocaleString("en")} bytes. The app
          shows files of up to 20 MB: open it in an editor.
        </p>
      );
    case "not-text":
      return (
        <p className="no-source">
          This file isn't text, so there is no source to show.
        </p>
      );
    case "deleted":
      return (
        <p className="no-source">
          This file was deleted. It is shown again when it is back.
        </p>
      );
  }
}

type TextContent = Extract<FileContent, { kind: "text" }>;

function TextView({
  content,
  spot,
  arrived,
  textRef,
  readerRef,
  ...props
}: SourceViewProps & { content: TextContent }) {
  const holder = useRef<HTMLDivElement>(null);
  const editor = useRef<Editor>(null);
  const lastArrived = useRef(arrived);
  const [menu, setMenu] = useState<{ pressed: PressedName; text: string }>();
  // Its name can be gone from another text, or stand elsewhere.
  if (menu && menu.text !== content.text) setMenu(undefined);
  const actions = useEffectEvent(() => ({
    ...props.actions,
    onMenu: (pressed: PressedName) => setMenu({ pressed, text: content.text }),
  }));
  useRestoreLostFocusAfter(menu !== undefined, textRef);

  const open = useEffectEvent((parent: HTMLElement) => {
    const opened = openEditor(parent, content, spot.place.path, () =>
      actions(),
    );
    opened.moveTo(spot, content);
    if (spot === arrived) opened.focusFrom(parent);
    return opened;
  });
  useLayoutEffect(() => {
    const opened = open(holder.current as HTMLDivElement);
    editor.current = opened;
    return () => opened.close();
  }, []);
  useImperativeHandle(textRef, () => (editor.current as Editor).text, []);
  useImperativeHandle(readerRef, () => (editor.current as Editor).reader, []);

  const follow = useEffectEvent((to: Spot | undefined) => {
    if (!to || to === lastArrived.current) return;
    lastArrived.current = to;
    // The focus takes a view at its top back to where it was scrolled before.
    editor.current?.focusFrom(holder.current as HTMLDivElement);
    editor.current?.moveTo(to, content);
  });
  useLayoutEffect(() => follow(arrived), [arrived]);
  useLayoutEffect(() => editor.current?.show(content), [content]);

  return (
    <>
      <div ref={holder} className="source" />
      {menu && (
        <NameMenu
          key={menu.pressed.time}
          pressed={menu.pressed}
          onClose={() => setMenu(undefined)}
        />
      )}
    </>
  );
}

type Editor = ReturnType<typeof openEditor>;

function openEditor(
  parent: HTMLElement,
  content: TextContent,
  path: string,
  actions: () => SourceActions & MenuActions,
) {
  const colors = new Compartment();
  const colorsOf = ({ highlight }: TextContent) =>
    highlight ? highlighting(path) : [];
  const signature = signatures(actions);
  const view = new EditorView({
    parent,
    doc: content.text,
    extensions: [
      readOnlySource(fileName(path)),
      nameLinks(actions),
      menuOnPress(actions),
      signature.shown,
      reportCursor(actions),
      colors.of(colorsOf(content)),
    ],
  });
  let highlighted = content.highlight;
  const scroll = scrollOf(view, (...at) => actions().onScroll(...at));

  function show(next: TextContent): void {
    if (next.highlight !== highlighted) {
      highlighted = next.highlight;
      view.dispatch({ effects: colors.reconfigure(colorsOf(next)) });
    }
    const wasUntouched = scroll.isUntouched();
    replaceText(view, next.text);
    scroll.settle(wasUntouched);
    scroll.tell();
  }

  /** Finds the place in the text it was left in, then in the text now. */
  function moveTo(spot: Spot, now: TextContent): void {
    if (spot.content) replaceText(view, spot.content.text);
    scrollTo(view, topOfSpot(view, spot, selectAt(view, spot)));
    scroll.settle(spot.topLine !== undefined);
    show(now);
  }

  const { jump, findUsages } = askAtCursor(view, actions);
  return {
    text: view.contentDOM,
    reader: {
      find: () => openSearchPanel(view),
      jump,
      findUsages,
      showSignature: () => signature.showAtCursor(view),
    } satisfies Reader,
    show,
    moveTo,
    /** Takes the focus from what is around the view, and from nothing else. */
    focusFrom(around: HTMLElement): void {
      if (document.activeElement?.contains(around)) view.focus();
    },
    close(): void {
      scroll.close();
      view.destroy();
    },
  };
}

/** Tells of the scroll, and which line is at the top. */
function scrollOf(view: EditorView, onScroll: SourceActions["onScroll"]) {
  /**
   * Where the line that was asked for put it, until it is scrolled. The end of
   * the text can be in the way of that line.
   */
  let untouchedTop: number | undefined;
  const isUntouched = () => view.scrollDOM.scrollTop === untouchedTop;
  function tell(): void {
    const isAtLine = isUntouched();
    if (!isAtLine) untouchedTop = undefined;
    const topLine = isAtLine ? undefined : lineAtTop(view);
    onScroll(view.scrollDOM.scrollTop, topLine);
  }
  view.scrollDOM.addEventListener("scroll", tell);
  return {
    isUntouched,
    tell,
    settle(isAtLine: boolean): void {
      untouchedTop = isAtLine ? view.scrollDOM.scrollTop : undefined;
    },
    close: () => view.scrollDOM.removeEventListener("scroll", tell),
  };
}

/** Changes only the text that differs, and leaves the rest in its place. */
function replaceText(view: EditorView, text: string): void {
  const before = view.state.doc;
  const change = smallestChange(
    before.toString(),
    text.replace(/\r\n?/g, "\n"),
  );
  if (!change) return;
  const { scrollTop } = view.scrollDOM;
  const first = view.lineBlockAtHeight(scrollTop);
  const { main } = view.state.selection;
  const after = view.state.changes(change).apply(before);
  const moved = (position: number) =>
    positionAfter(change, position, before, after);
  view.dispatch({
    changes: change,
    selection: { anchor: moved(main.anchor), head: moved(main.head) },
  });
  measureNow(view);
  const top = view.lineBlockAt(moved(first.from)).top;
  scrollTo(view, top + scrollTop - first.top);
}

/**
 * Gives where the cursor is then. A selection that reached beyond the text is
 * dropped: what is there now isn't what was selected.
 */
function selectAt(view: EditorView, { place, anchor = place }: Spot): number {
  const { doc } = view.state;
  const head = positionOf(place, doc);
  const isWhole = isInside(anchor, doc) && isInside(place, doc);
  const from = isWhole ? positionOf(anchor, doc) : head;
  view.dispatch({ selection: { anchor: from, head } });
  return head;
}

const isInside = ({ line, column }: Point, doc: Text) =>
  line < doc.lines && column <= doc.line(line + 1).length;

function scrollTo(view: EditorView, top: number): void {
  measureNow(view);
  view.scrollDOM.scrollTop = top;
}

/** The scroll that puts a position's line in the middle of the view. */
function middleTop(view: EditorView, position: number): number {
  measureNow(view);
  const { top, height } = view.lineBlockAt(position);
  return top - (view.scrollDOM.clientHeight - height) / 2;
}

/** `head` is where the spot's place is in the text. */
function topOfSpot(view: EditorView, spot: Spot, head: number): number {
  const { scrollTop, topLine } = spot;
  if (scrollTop !== undefined) return scrollTop;
  return topLine === undefined ? middleTop(view, head) : topOf(view, topLine);
}

/** The line at the top of the view, from 0, and how far within it. */
function lineAtTop(view: EditorView): number {
  const height = view.scrollDOM.scrollTop - view.documentPadding.top;
  const line = view.lineBlockAtHeight(height);
  const within = (height - line.top) / line.height;
  const { number } = view.state.doc.lineAt(line.from);
  return number - 1 + Math.min(Math.max(within, 0), 1);
}

/** The scroll that has `lineAtTop` tell this line. */
function topOf(view: EditorView, topLine: number): number {
  measureNow(view);
  const { doc } = view.state;
  const number = Math.min(Math.floor(topLine), doc.lines - 1);
  const { top, height } = view.lineBlockAt(doc.line(number + 1).from);
  const inText = top + height * Math.min(topLine - number, 1);
  return inText === 0 ? 0 : inText + view.documentPadding.top;
}

const readOnlySource = (name: string): Extension => [
  EditorState.readOnly.of(true),
  EditorState.phrases.of(PHRASES),
  EditorView.contentAttributes.of({ "aria-label": `Source of ${name}` }),
  lineNumbers(),
  search({ top: true }),
  keymap.of(searchKeymap.filter(({ key }) => key !== "Mod-f")),
  looks,
];

const reportCursor = (actions: () => SourceActions): Extension =>
  EditorView.updateListener.of((update) => {
    const { docChanged, selectionSet, state, transactions } = update;
    if (!docChanged && !selectionSet) return;
    const { head, anchor, empty } = state.selection.main;
    const selected = empty ? undefined : pointAt(anchor, state.doc);
    actions().onCursor(pointAt(head, state.doc), selected);
    if (transactions.some((each) => each.isUserEvent("select"))) {
      actions().onMove();
    }
  });

const PHRASES = {
  next: "Next",
  previous: "Previous",
  all: "All",
  "match case": "Match case",
  regexp: "Regular expression",
  "by word": "Whole words",
  close: "Close the search",
};

const looks = EditorView.theme({
  "&": { height: "100%", background: "var(--page)" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { font: "var(--code)" },
  ".cm-content": { padding: "10px 0 60px", caretColor: "var(--text)" },
  ".cm-gutters": {
    color: "var(--line-number)",
    background: "var(--page)",
    border: "none",
  },
  ".cm-lineNumbers .cm-gutterElement": {
    minWidth: "62px",
    padding: "0 20px 0 8px",
  },
  ".cm-line": { padding: "0" },
  ".cm-line:hover": {
    background: "color-mix(in srgb, var(--text) 3%, transparent)",
  },
  // The colors of the syntax are on the parts within.
  ".cm-content:not(:active) .cm-name-link, .cm-content:not(:active) .cm-name-link *":
    {
      color: "var(--accent-text)",
      cursor: "pointer",
    },
  ".cm-content:not(:active) .cm-name-link": { textDecoration: "underline" },
  "&.cm-editor .cm-tooltip": {
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
    background: "var(--page)",
    border: "1px solid var(--line)",
    borderRadius: "8px",
    boxShadow: "var(--raised)",
  },
  ".answer": {
    maxHeight: "40vh",
    padding: "8px 11px",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    overflowY: "auto",
    scrollbarWidth: "thin",
  },
  ".answer.signature": { font: "var(--small-code)" },
  ".cm-searchMatch": {
    background: "none",
    outline: "1px solid var(--accent-text)",
  },
  ".cm-searchMatch-selected": { background: "var(--selected-text)" },
  ".cm-panels": { color: "var(--text)", background: "var(--side)" },
  ".cm-panels-top": { borderBottom: "1px solid var(--line)" },
  ".cm-panel.cm-search": { padding: "8px 32px 8px 12px" },
  ".cm-textfield, .cm-button": {
    font: "inherit",
    height: "26px",
    padding: "0 10px",
    border: "1px solid var(--line)",
    borderRadius: "5px",
    background: "var(--page)",
  },
  ".cm-textfield:focus": { borderColor: "var(--focus)" },
  ".cm-button:active": { backgroundImage: "none" },
  ".cm-panel.cm-search [name=close]": {
    right: "8px",
    top: "8px",
    border: "none",
  },
});
