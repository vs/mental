import { search, searchKeymap } from "@codemirror/search";
import {
  Compartment,
  EditorState,
  type Extension,
  type Text,
} from "@codemirror/state";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";
import {
  type Ref,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
} from "react";
import type { FileContent, Place } from "../host/contract.ts";
import { highlighting } from "./highlight.ts";
import { signatures } from "./hover.ts";
import { type Corner, jumpFromNames, type Name } from "./names.ts";
import type { Spot } from "./state/history.ts";
import { fileName } from "./state/tabs.ts";
import { positionAfter, smallestChange } from "./state/text-change.ts";

interface SourceViewProps {
  content: FileContent;
  /** Where the view opens. Later, the view keeps its own place. */
  spot: Spot;
  /** Where the newest jump went. The view goes there, also once it is open. */
  arrived: Spot | undefined;
  /** For the focus: the text, while there is one. */
  textRef: Ref<HTMLElement>;
  actions: SourceActions;
}

export interface SourceActions {
  onCursor: (line: number, column: number) => void;
  onScroll: (scrollTop: number) => void;
  /** The user put the cursor elsewhere. */
  onMove: () => void;
  /** The user asked where the name is declared; without one, only by key. */
  onJump: (name: Name | undefined, corner: Corner) => void;
  signatureOf: (name: Name) => Promise<string | null>;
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
  ...props
}: SourceViewProps & { content: TextContent }) {
  const holder = useRef<HTMLDivElement>(null);
  const editor = useRef<Editor>(null);
  const lastArrived = useRef(arrived);
  const actions = useEffectEvent(() => props.actions);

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

  const follow = useEffectEvent((to: Spot | undefined) => {
    if (!to || to === lastArrived.current) return;
    lastArrived.current = to;
    editor.current?.moveTo(to, content);
    editor.current?.focusFrom(holder.current as HTMLDivElement);
  });
  useLayoutEffect(() => follow(arrived), [arrived]);
  useLayoutEffect(() => editor.current?.show(content), [content]);

  return <div ref={holder} className="source" />;
}

type Editor = ReturnType<typeof openEditor>;

function openEditor(
  parent: HTMLElement,
  content: TextContent,
  path: string,
  actions: () => SourceActions,
) {
  const colors = new Compartment();
  const colorsOf = ({ highlight }: TextContent) =>
    highlight ? highlighting(path) : [];
  const view = new EditorView({
    parent,
    doc: content.text,
    extensions: [
      readOnlySource(fileName(path)),
      jumpFromNames((name, corner) => actions().onJump(name, corner)),
      signatures((name) => actions().signatureOf(name)),
      reportCursor(actions),
      colors.of(colorsOf(content)),
    ],
  });
  let highlighted = content.highlight;
  const tellScroll = () => actions().onScroll(view.scrollDOM.scrollTop);
  view.scrollDOM.addEventListener("scroll", tellScroll);

  function show(next: TextContent): void {
    if (next.highlight !== highlighted) {
      highlighted = next.highlight;
      view.dispatch({ effects: colors.reconfigure(colorsOf(next)) });
    }
    replaceText(view, next.text);
    tellScroll();
  }

  /** Finds the place in the text it was left in, then in the text now. */
  function moveTo({ place, scrollTop, text }: Spot, now: TextContent): void {
    if (text !== undefined) replaceText(view, text);
    const anchor = positionOf(place, view.state.doc);
    view.dispatch({ selection: { anchor } });
    scrollTo(view, scrollTop ?? middleTop(view, anchor));
    show(now);
  }

  return {
    text: view.contentDOM,
    show,
    moveTo,
    /** Takes the focus from what is around the view, and from nothing else. */
    focusFrom(around: HTMLElement): void {
      if (document.activeElement?.contains(around)) view.focus();
    },
    close(): void {
      view.scrollDOM.removeEventListener("scroll", tellScroll);
      view.destroy();
    },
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

function positionOf({ line, column }: Place, doc: Text): number {
  const { from, to } = doc.line(Math.min(line + 1, doc.lines));
  return Math.min(from + column, to);
}

const readOnlySource = (name: string): Extension => [
  EditorState.readOnly.of(true),
  EditorState.phrases.of(PHRASES),
  EditorView.contentAttributes.of({ "aria-label": `Source of ${name}` }),
  lineNumbers(),
  search({ top: true }),
  keymap.of(searchKeymap),
  looks,
];

const reportCursor = (actions: () => SourceActions): Extension =>
  EditorView.updateListener.of((update) => {
    const { docChanged, selectionSet, state, transactions } = update;
    if (!docChanged && !selectionSet) return;
    const { head } = state.selection.main;
    const { number, from } = state.doc.lineAt(head);
    actions().onCursor(number - 1, head - from);
    if (transactions.some((each) => each.isUserEvent("select"))) {
      actions().onMove();
    }
  });

/** Reading a position makes the view measure its lines at once. */
function measureNow(view: EditorView): void {
  view.coordsAtPos(0);
}

const PHRASES = {
  next: "Next",
  previous: "Previous",
  all: "All",
  "match case": "Match case",
  regexp: "Regular expression",
  "by word": "Whole words",
  close: "Close the search",
};

/** The editor's own panels are at 300, and its line numbers at 200. */
const ABOVE_PANELS = "301";

const looks = EditorView.theme({
  "&": { height: "100%", background: "var(--page)" },
  "&.cm-focused": { outline: "none" },
  "&:has(.cm-content:focus-visible)::after": {
    content: '""',
    position: "absolute",
    inset: "0",
    zIndex: ABOVE_PANELS,
    border: "2px solid var(--accent-text)",
    pointerEvents: "none",
  },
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
  ".cm-line": { padding: "0 24px 0 0" },
  ".cm-line:hover": {
    background: "color-mix(in srgb, var(--text) 3%, transparent)",
  },
  "&.cm-editor .cm-tooltip": {
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
    background: "var(--page)",
    border: "1px solid var(--line)",
    borderRadius: "8px",
    boxShadow: "var(--raised)",
  },
  ".signature": {
    maxHeight: "40vh",
    padding: "8px 11px",
    font: "var(--small-code)",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    overflowY: "auto",
    scrollbarWidth: "thin",
  },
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
  ".cm-button:active": { backgroundImage: "none" },
  ".cm-panel.cm-search [name=close]": {
    right: "8px",
    top: "8px",
    border: "none",
  },
});
