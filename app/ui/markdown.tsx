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
import type { Language } from "../host/contract.ts";
import { type ColoredText, coloredTexts } from "./highlight.ts";
import type { Spot } from "./state/history.ts";
import {
  type Block,
  type Callout,
  type Footnote,
  type Inline,
  type List,
  type MarkdownPage,
  MOST_COLORED,
  type Table,
} from "./state/markdown.ts";

/** A formatted Markdown file, or an empty page until it is read. */
export function MarkdownView(props: {
  name: string;
  page: MarkdownPage | undefined;
  spot: Spot;
  /** Where the newest jump went, if the page is to go there. */
  arrived: Spot | undefined;
  /** For the focus. */
  pageRef: RefObject<HTMLElement | null>;
  onScroll: (top: number) => void;
}) {
  const { name, page, spot, arrived, pageRef, onScroll } = props;
  const scroller = useRef<HTMLDivElement>(null);
  useImperativeHandle(pageRef, () => scroller.current as HTMLElement, []);

  const isRead = page !== undefined;
  const goTo = useEffectEvent((to: Spot | undefined, isRead: boolean) => {
    const view = scroller.current as HTMLElement;
    if (spot === to && document.activeElement?.contains(view)) {
      view.focus({ preventScroll: true });
    }
    if (isRead) view.scrollTop = spot.pageTop ?? 0;
  });
  useLayoutEffect(() => goTo(arrived, isRead), [arrived, isRead]);
  useEffect(() => selectOnly(scroller.current as HTMLElement), []);

  return (
    <div
      ref={scroller}
      role="document"
      aria-label={`Page of ${name}`}
      aria-busy={!isRead}
      className="source markdown"
      tabIndex={isRead ? 0 : -1}
      onScroll={({ currentTarget }) => onScroll(currentTarget.scrollTop)}
    >
      {page ? (
        <Page page={page} />
      ) : (
        <p className="unread-page">Reading the page…</p>
      )}
    </div>
  );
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
      {frontMatter && <pre className="front-matter">{frontMatter}</pre>}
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

function drawnBlock(block: Block): ReactNode {
  switch (block.kind) {
    case "paragraph":
      return <p>{drawnParts(block.parts)}</p>;
    case "heading": {
      const Heading = `h${block.level}` as const;
      return <Heading>{drawnParts(block.parts)}</Heading>;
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
      return <hr />;
    case "raw":
      return <pre className="raw">{block.text}</pre>;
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
      return <Picture address={part.address}>{drawnParts(part.parts)}</Picture>;
    case "mark":
      return drawnMark(part.note, part.use);
  }
}

/** Tells where a link leads, and leads nowhere. */
function Link(props: { address: string; children: ReactNode }) {
  return (
    <span className="link" title={props.address}>
      {props.children}
    </span>
  );
}

/** What stands for an image, which isn't loaded. */
function Picture(props: { address: string; children: ReactNode }) {
  return (
    <span className="picture" title={props.address}>
      {props.children}
    </span>
  );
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
function drawnCallout({ name, title, blocks }: Callout): ReactNode {
  const { look, Icon } =
    looks.find(({ names }) => names.includes(name)) ?? note;
  const shownName = name.charAt(0).toUpperCase() + name.slice(1);
  return (
    <div role="note" className={`callout callout-${look}`}>
      <p className="callout-title">
        {title.length > 0 ? (
          <>
            <Icon size={18} role="img" aria-label={shownName} />
            <span>{drawnParts(title)}</span>
          </>
        ) : (
          <>
            <Icon size={18} />
            <span>{shownName}</span>
          </>
        )}
      </p>
      {drawn(blocks, drawnBlock)}
    </div>
  );
}

/** The room beside a list for its longest number. */
const roomFor = (last: number) => ({
  paddingLeft: `max(28px, calc(${String(last).length}ch + 10px))`,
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

function drawnCode(code: { language: string; text: string }): ReactNode {
  const { text } = code;
  const language = Object.hasOwn(languages, code.language)
    ? languages[code.language]
    : undefined;
  const isColored = language && text.length <= MOST_COLORED;
  return (
    <pre className="code">
      <code>
        {isColored ? drawn(coloredTexts(text, language), drawnColored) : text}
      </code>
    </pre>
  );
}

const drawnColored = ({ text, color }: ColoredText) =>
  color ? <span className={color}>{text}</span> : text;

function drawnTable({ aligned, head, rows }: Table): ReactNode {
  const styleAt = (at: number) => {
    const side = aligned[at];
    return side ? { textAlign: side } : undefined;
  };
  return (
    <div className="table">
      <table>
        <thead>
          <tr>
            {drawn(head, (cell, at) => (
              <th scope="col" style={styleAt(at)}>
                {drawnParts(cell)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {drawn(rows, (row) => (
            <tr>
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
