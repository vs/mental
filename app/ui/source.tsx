import { search, searchKeymap } from "@codemirror/search";
import {
  Compartment,
  EditorSelection,
  EditorState,
  type Extension,
  type Text,
} from "@codemirror/state";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";
import { useEffectEvent, useLayoutEffect, useRef } from "react";
import type { FileContent } from "../host/contract.ts";
import { highlighting } from "./highlight.ts";
import { fileName, type OpenFile } from "./state/tabs.ts";
import { positionAfter, smallestChange } from "./state/text-change.ts";

/** A place in a file, counted from 0; columns are in UTF-16 units. */
export interface Spot {
  line: number;
  column: number;
  scrollTop: number;
  /** The text the place was left in; without it, the place is in the content. */
  text?: string | undefined;
}

interface SourceViewProps {
  content: FileContent;
  /** Where the view opens. Later, the view keeps its own place. */
  place: OpenFile & Spot;
  onCursor: (line: number, column: number) => void;
  onScroll: (scrollTop: number) => void;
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
  place,
  ...reports
}: SourceViewProps & { content: TextContent }) {
  const holder = useRef<HTMLDivElement>(null);
  const editor = useRef<Editor>(null);
  const onCursor = useEffectEvent(reports.onCursor);
  const onScroll = useEffectEvent(reports.onScroll);
  const open = useEffectEvent((parent: HTMLElement) =>
    openEditor(parent, content, place, {
      onCursor: (line, column) => onCursor(line, column),
      onScroll: (scrollTop) => onScroll(scrollTop),
    }),
  );

  useLayoutEffect(() => {
    const opened = open(holder.current as HTMLDivElement);
    editor.current = opened;
    return () => opened.close();
  }, []);
  useLayoutEffect(() => editor.current?.show(content), [content]);

  return <div ref={holder} className="source" />;
}

type Editor = ReturnType<typeof openEditor>;

function openEditor(
  parent: HTMLElement,
  content: TextContent,
  place: OpenFile & Spot,
  { onCursor, onScroll }: Pick<SourceViewProps, "onCursor" | "onScroll">,
) {
  const colors = new Compartment();
  const colorsOf = ({ highlight }: TextContent) =>
    highlight ? highlighting(place.path) : [];
  const view = new EditorView({
    parent,
    doc: place.text ?? content.text,
    extensions: [
      readOnlySource(fileName(place.path)),
      reportCursor(onCursor),
      colors.of(colorsOf(content)),
    ],
  });
  let highlighted = content.highlight;
  const cursor = positionOf(place, view.state.doc);
  view.dispatch({ selection: EditorSelection.cursor(cursor) });
  scrollTo(view, place.scrollTop);
  const tellScroll = () => onScroll(view.scrollDOM.scrollTop);
  view.scrollDOM.addEventListener("scroll", tellScroll);

  function show(next: TextContent): void {
    if (next.highlight !== highlighted) {
      highlighted = next.highlight;
      view.dispatch({ effects: colors.reconfigure(colorsOf(next)) });
    }
    replaceText(view, next.text.replace(/\r\n?/g, "\n"));
    tellScroll();
  }

  return {
    show,
    close(): void {
      view.scrollDOM.removeEventListener("scroll", tellScroll);
      view.destroy();
    },
  };
}

/** Changes only the text that differs, and leaves the rest in its place. */
function replaceText(view: EditorView, text: string): void {
  const before = view.state.doc;
  const change = smallestChange(before.toString(), text);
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

function positionOf({ line, column }: Spot, doc: Text): number {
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

const reportCursor = (onCursor: SourceViewProps["onCursor"]): Extension =>
  EditorView.updateListener.of(({ docChanged, selectionSet, state }) => {
    if (!docChanged && !selectionSet) return;
    const { head } = state.selection.main;
    const { number, from } = state.doc.lineAt(head);
    onCursor(number - 1, head - from);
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
