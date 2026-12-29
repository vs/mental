import {
  Check,
  Info,
  Lightbulb,
  OctagonX,
  Quote,
  TriangleExclamationPoint,
  Undo2,
} from "lucide-react";
import {
  Children,
  memo,
  type ReactNode,
  type RefObject,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
} from "react";
import type { Host, Language } from "../host/contract.ts";
import { type ColoredText, coloredTexts } from "./highlight.ts";
import { MarkdownImage, ShownPictures } from "./markdown-images.tsx";
import {
  atHeading,
  Link,
  type Links,
  noHeading,
  ShownLinks,
  usePageLinks,
} from "./markdown-links.tsx";
import { pageLines } from "./page-lines.ts";
import { usePictures } from "./pictures.ts";
import type { Spot } from "./state/history.ts";
import {
  type Block,
  type Callout,
  type Footnote,
  type Inline,
  type Lines,
  type List,
  type MarkdownPage,
  MOST_COLORED,
  type Table,
} from "./state/markdown.ts";
import { movedTo } from "./state/text-change.ts";

interface MarkdownViewProps {
  host: Host;
  name: string;
  page: MarkdownPage | undefined;
  /** The text that the page is of. */
  content: { text: string };
  spotNow: () => Spot;
  /** Where the newest jump went, if the page is to go there. */
  arrived: Spot | undefined;
  /** For the focus. */
  pageRef: RefObject<HTMLElement | null>;
  onSpot: (spot: Spot) => void;
  links: Links;
}

/** A formatted Markdown file, or an empty page until it is read. */
export function MarkdownView(props: MarkdownViewProps) {
  const { host, name, page, spotNow, links } = props;
  const scroller = useRef<HTMLDivElement>(null);
  useImperativeHandle(props.pageRef, () => scroller.current as HTMLElement, []);
  const tellPlace = usePlace(scroller, props);
  const shown = usePageLinks(scroller, page, spotNow().place, links);
  const pictures = usePictures(host);
  useEffect(() => selectOnly(scroller.current as HTMLElement), []);

  const isRead = page !== undefined;
  return (
    <div
      ref={scroller}
      role="document"
      aria-label={`Page of ${name}`}
      aria-busy={!isRead}
      className="source markdown"
      tabIndex={isRead ? 0 : -1}
      onScroll={page && (({ currentTarget }) => tellPlace(currentTarget))}
    >
      {page ? (
        <ShownLinks value={shown}>
          <ShownPictures value={pictures}>
            <Page page={page} />
          </ShownPictures>
        </ShownLinks>
      ) : (
        <p className="unread-page">Reading the page…</p>
      )}
    </div>
  );
}

/** Goes where a jump leads, and returns what tells where the user scrolls to. */
function usePlace(
  scroller: RefObject<HTMLElement | null>,
  { page, content, spotNow, arrived, onSpot, links }: MarkdownViewProps,
) {
  const drawn = useRef<Drawn>(null);
  const goTo = useEffectEvent(
    (to: Spot | undefined, page: MarkdownPage | undefined) => {
      const view = scroller.current as HTMLElement;
      const spot = spotNow();
      const isFocused = spot === to && holdsFocus(view);
      if (isFocused) view.focus({ preventScroll: true });
      if (!page) return;
      const lines = pageLines(view, page.lineCount);
      const moved = movedTo(atHeading(spot, page), content);
      if (moved.heading) links.onProblem(noHeading(moved.heading));
      if (isFocused) focusOnHeading(view, moved);
      view.scrollTop = lines.topAt(moved.topLine ?? 0);
      drawn.current = { lines, untouchedTop: view.scrollTop };
      onSpot({ ...moved, heading: undefined });
    },
  );
  useLayoutEffect(() => goTo(arrived, page), [arrived, page]);
  const stay = useEffectEvent(() => {
    if (drawn.current?.untouchedTop === undefined) return;
    const view = scroller.current as HTMLElement;
    const { lines } = drawn.current;
    view.scrollTop = lines.topAt(spotNow().topLine ?? 0);
    drawn.current = { lines, untouchedTop: view.scrollTop };
  });
  // Once the user scrolls, the browser itself keeps what is in sight there.
  useEffect(() => whenDrawn(scroller.current as HTMLElement, stay), [scroller]);

  return ({ scrollTop }: HTMLElement): void => {
    const { lines, untouchedTop } = drawn.current as Drawn;
    if (scrollTop === untouchedTop) return;
    drawn.current = { lines, untouchedTop: undefined };
    onSpot({
      ...spotNow(),
      scrollTop: undefined,
      topLine: lines.lineAt(scrollTop),
      content,
    });
  };
}

/** Tells of the images that take their room. Returns what ends that. */
function whenDrawn(view: HTMLElement, tell: () => void): () => void {
  const observer = new MutationObserver(tell);
  observer.observe(view, { childList: true, subtree: true });
  return () => observer.disconnect();
}

const holdsFocus = (view: HTMLElement) =>
  view.contains(document.activeElement) ||
  document.activeElement?.contains(view);

/** So that Tab goes on from there, and a screen reader reads on from there. */
function focusOnHeading(view: HTMLElement, { place, topLine }: Spot): void {
  if (topLine !== place.line) return;
  const heading = view.querySelector<HTMLElement>(
    `:is(h1, h2, h3, h4, h5, h6)[data-line="${topLine}"]`,
  );
  if (!heading) return;
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
}

interface Drawn {
  lines: ReturnType<typeof pageLines>;
  /**
   * Where the page went by itself, until it is scrolled. The line that was asked
   * for is kept, as the end of the page can be in its way.
   */
  untouchedTop: number | undefined;
}

/**
 * Has "Select all" select this view alone while it has the focus, whether a key
 * or the menu asks for it. Returns what ends that.
 */
function selectOnly(view: HTMLElement): () => void {
  function select(event: Event): void {
    const isAll = event.target === document.body;
    if (!isAll || !view.contains(document.activeElement)) return;
    event.preventDefault();
    getSelection()?.selectAllChildren(view);
  }
  document.addEventListener("selectstart", select);
  return () => document.removeEventListener("selectstart", select);
}

const Page = memo(({ page }: { page: MarkdownPage }) => {
  const { frontMatter, blocks, notes } = page;
  return (
    <article>
      {frontMatter && (
        <pre
          className="front-matter"
          {...at({ first: 1, end: frontMatter.split("\n").length })}
        >
          {frontMatter}
        </pre>
      )}
      {drawn(blocks, drawnBlock)}
      {notes.length > 0 && (
        <section className="footnotes" aria-label="Footnotes">
          <ol style={roomFor(notes.length)}>{drawn(notes, drawnNote)}</ol>
        </section>
      )}
    </article>
  );
});

/** The parts of a file have no names, only their places. */
function drawn<Part>(
  parts: Part[],
  draw: (part: Part, at: number) => ReactNode,
): ReactNode {
  return Children.toArray(parts.map(draw));
}

/** What `pageLines` finds a part by. */
const at = ({ first, end }: Lines) => ({ "data-line": first, "data-end": end });

function drawnBlock(block: Block): ReactNode {
  switch (block.kind) {
    case "paragraph":
      return <p {...at(block.lines)}>{drawnParts(block.parts)}</p>;
    case "heading": {
      const Heading = `h${block.level}` as const;
      return <Heading {...at(block.lines)}>{drawnParts(block.parts)}</Heading>;
    }
    case "quote":
      return <blockquote>{drawn(block.blocks, drawnBlock)}</blockquote>;
    case "callout":
      return drawnCallout(block);
    case "list":
      return drawnList(block);
    case "code":
      return drawnCode(block);
    case "table":
      return drawnTable(block);
    case "rule":
      return <hr {...at(block.lines)} />;
    case "raw":
      return (
        <pre className="raw" {...at(block.lines)}>
          {block.text}
        </pre>
      );
  }
}

const drawnParts = (parts: Inline[]) => drawn(parts, drawnInline);

function drawnInline(part: Inline): ReactNode {
  if (typeof part === "string") return part;
  switch (part.kind) {
    case "emphasis":
      return <em>{drawnParts(part.parts)}</em>;
    case "strong":
      return <strong>{drawnParts(part.parts)}</strong>;
    case "deleted":
      return <del>{drawnParts(part.parts)}</del>;
    case "code":
      return <code>{drawnParts(part.parts)}</code>;
    case "raw":
      return <span className="raw">{drawnParts(part.parts)}</span>;
    case "break":
      return <br />;
    case "long":
      return (
        <span className="long">
          {drawn(part.pieces, (piece, at) => (
            <>
              {at > 0 && <wbr />}
              {piece}
            </>
          ))}
        </span>
      );
    case "link":
      return <Link address={part.address}>{drawnParts(part.parts)}</Link>;
    case "image":
      return (
        <MarkdownImage address={part.address} alt={part.alt}>
          {drawnParts(part.parts)}
        </MarkdownImage>
      );
    case "mark":
      return drawnMark(part.note, part.use);
  }
}

interface Look {
  look: string;
  Icon: typeof Info;
  names: string[];
}

const note: Look = { look: "note", Icon: Info, names: [] };
const looks: Look[] = [
  {
    look: "tip",
    Icon: Lightbulb,
    names: ["tip", "hint", "important", "success", "check", "done"],
  },
  {
    look: "warning",
    Icon: TriangleExclamationPoint,
    names: ["warning", "caution", "attention", "question", "help", "faq"],
  },
  {
    look: "danger",
    Icon: OctagonX,
    names: ["danger", "error", "bug", "failure", "fail", "missing"],
  },
  { look: "quote", Icon: Quote, names: ["quote", "cite"] },
];

/** A name that is unknown has the look of a note. */
function drawnCallout({ name, title, blocks, lines }: Callout): ReactNode {
  const { look, Icon } =
    looks.find(({ names }) => names.includes(name)) ?? note;
  const kind = name.charAt(0).toUpperCase() + name.slice(1);
  return (
    <div role="note" className={`callout callout-${look}`}>
      <p className="callout-title" {...at(lines)}>
        {title.length > 0 ? (
          <>
            <Icon size={18} role="img" aria-label={kind} />
            <span>{drawnParts(title)}</span>
          </>
        ) : (
          <>
            <Icon size={18} />
            <span>{kind}</span>
          </>
        )}
      </p>
      {drawn(blocks, drawnBlock)}
    </div>
  );
}

/** The room beside a list for its longest number, whose dot and space fit in 1ch. */
const roomFor = (last: number) => ({
  paddingLeft: `max(28px, calc(${String(last).length + 1}ch + 1px))`,
});

function drawnList({ start, isLoose, items }: List): ReactNode {
  const className = isLoose ? "loose" : undefined;
  const shown = drawn(items, ({ isDone, blocks }) =>
    isDone === undefined ? (
      <li>{drawn(blocks, drawnBlock)}</li>
    ) : (
      <li className="task">
        <TaskBox isDone={isDone} />
        {drawn(blocks, drawnBlock)}
      </li>
    ),
  );
  return start === undefined ? (
    <ul className={className}>{shown}</ul>
  ) : (
    <ol
      className={className}
      start={start}
      style={roomFor(start + items.length - 1)}
    >
      {shown}
    </ol>
  );
}

function TaskBox({ isDone }: { isDone: boolean }) {
  return (
    <span
      role="img"
      aria-label={isDone ? "Done" : "To do"}
      className="task-box"
    >
      {isDone && <Check size={12} />}
    </span>
  );
}

const languages: Record<string, Language> = {
  py: "python",
  python: "python",
  python3: "python",
  pyi: "python",
  rs: "rust",
  rust: "rust",
};

function drawnCode(code: {
  language: string;
  text: string;
  lines: Lines;
}): ReactNode {
  const { text, lines } = code;
  const language = Object.hasOwn(languages, code.language)
    ? languages[code.language]
    : undefined;
  const isColored = language && text.length <= MOST_COLORED;
  return (
    <pre className="code" {...at(lines)}>
      <code>
        {isColored ? drawn(coloredTexts(text, language), drawnColored) : text}
      </code>
    </pre>
  );
}

const drawnColored = ({ text, color }: ColoredText) =>
  color ? <span className={color}>{text}</span> : text;

function drawnTable({ aligned, head, rows, lines }: Table): ReactNode {
  const rowAt = (first: number) => at({ first, end: first + 1 });
  // The line below the head says how the columns are aligned.
  const firstRow = lines.first + 2;
  const styleAt = (at: number) => {
    const side = aligned[at];
    return side ? { textAlign: side } : undefined;
  };
  return (
    <div className="table">
      <table>
        <thead>
          <tr {...rowAt(lines.first)}>
            {drawn(head, (cell, at) => (
              <th scope="col" style={styleAt(at)}>
                {drawnParts(cell)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {drawn(rows, (row, index) => (
            <tr {...rowAt(firstRow + index)}>
              {drawn(row, (cell, at) => (
                <td style={styleAt(at)}>{drawnParts(cell)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const markId = (note: number, use: number) => `footnote-${note}-mark-${use}`;
const backId = (note: number, use: number) => `footnote-${note}-back-${use}`;
/** Also scrolls to it. */
const focusOn = (id: string) => document.getElementById(id)?.focus();

function drawnMark(note: number, use: number): ReactNode {
  return (
    <sup>
      <button
        type="button"
        id={markId(note, use)}
        aria-label={`Footnote ${note}`}
        onClick={() => focusOn(backId(note, use))}
      >
        {note}
      </button>
    </sup>
  );
}

function drawnNote({ uses, blocks }: Footnote, at: number): ReactNode {
  const note = at + 1;
  const backs = Array.from({ length: uses }, (_, index) => index + 1);
  return (
    <li>
      {drawn(blocks, drawnBlock)}
      {drawn(backs, (use) => (
        <button
          type="button"
          id={backId(note, use)}
          aria-label={`Back to mark ${use} of footnote ${note}`}
          onClick={() => focusOn(markId(note, use))}
        >
          <Undo2 size={14} />
        </button>
      ))}
    </li>
  );
}
