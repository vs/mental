import { type JSX, useEffect, useMemo, useRef } from "react";
import type { Node, NodeAnchor } from "../contract/snapshot.js";
import type { Key, Store } from "../state/store.js";
import { type Token, tokens } from "./highlight.js";

/** How many lines around the anchor a large file shows. */
const WINDOW = 400;

type Props = {
  store: Store;
  node: Node;
  /** The project's absolute directory, for a link that opens the editor. */
  dir: string | null;
  onFocus: (key: Key) => void;
};

/** The lines an anchor's quote stands at now: its own, or where it moved. */
function standing(anchor: NodeAnchor): [number, number] | null {
  switch (anchor.status.state) {
    case "exact":
      return anchor.lines;
    case "moved":
      return anchor.status.lines;
    case "broken":
      return null;
  }
}

const STATUS = {
  exact: "the quote stands where the anchor says",
  moved: "the quote has moved",
  broken: "the quote is no longer in the file",
};

/**
 * The code behind the focused node: its file around the anchored lines,
 * highlighted, with the anchor's status and a link to the editor. A line an
 * anchor of the same file covers focuses that record.
 */
export function Code({ store, node, dir, onFocus }: Props) {
  if (node.anchor == null) {
    return (
      <section aria-label="Code" className="code">
        <p className="code-none">No code stands behind this node.</p>
      </section>
    );
  }
  return (
    <AnchoredCode
      store={store}
      anchor={node.anchor}
      dir={dir}
      onFocus={onFocus}
    />
  );
}

type Row = { number: number; text: string; marks: Token[] };

function AnchoredCode({
  store,
  anchor,
  dir,
  onFocus,
}: Omit<Props, "node"> & { anchor: NodeAnchor }) {
  const text = store.source(anchor.path) ?? "";
  const lines = useMemo(() => text.split("\n"), [text]);
  const all = useMemo(() => tokens(anchor.path, text), [anchor.path, text]);
  const owners = useMemo(
    () => ownersOf(store, anchor.path),
    [store, anchor.path],
  );
  const at = standing(anchor);
  const state = anchor.status.state;
  const around = at === null ? anchor.lines[0] : at[0];
  const first = Math.max(
    1,
    Math.min(around - WINDOW / 2 + 1, lines.length - WINDOW + 1),
  );
  const last = Math.min(lines.length, first + WINDOW - 1);
  const rows = window(lines, all, first, last);
  const marked = useRef<HTMLLIElement>(null);

  useEffect(() => {
    marked.current?.scrollIntoView({ block: "center" });
  });

  const where = `${anchor.path}:${anchor.lines[0]}`;
  return (
    <section aria-label="Code" className="code">
      <header className="code-header">
        {dir === null ? (
          <span className="code-path">{where}</span>
        ) : (
          <a className="code-path" href={`vscode://file/${dir}/${where}`}>
            {where}
          </a>
        )}
        <span className={`code-status ${state}`}>{STATUS[state]}</span>
      </header>
      {state !== "exact" && (
        <figure className={`code-quote ${state}`}>
          <figcaption>Stored quote</figcaption>
          <pre>{anchor.quote}</pre>
        </figure>
      )}
      {lines.length > WINDOW && (
        <p className="code-window">
          lines {first} to {last} of {lines.length}
        </p>
      )}
      <ol className="code-lines">
        {rows.map(({ number, text: line, marks }) => {
          const inside = at !== null && number >= at[0] && number <= at[1];
          const owner = owners.get(number);
          const code = <code>{spans(line, marks)}</code>;
          return (
            <li
              key={number}
              ref={inside && number === at[0] ? marked : undefined}
              className={inside ? `code-line marked ${state}` : "code-line"}
              data-line={number}
            >
              <span className="code-number">{number}</span>
              {owner === undefined ? (
                code
              ) : (
                <button
                  type="button"
                  className="code-owner"
                  onClick={() => onFocus(owner)}
                >
                  {code}
                </button>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/**
 * Lines `first` to `last`, counted from 1, each with the tokens that overlap
 * it, cut to the line; a token over several lines marks each.
 */
function window(
  lines: string[],
  all: Token[],
  first: number,
  last: number,
): Row[] {
  let start = lines
    .slice(0, first - 1)
    .reduce((sum, line) => sum + line.length + 1, 0);
  return lines.slice(first - 1, last).map((text, offset) => {
    const end = start + text.length;
    const lineStart = start;
    const marks = all
      .filter((token) => token.to > lineStart && token.from < end)
      .map((token) => ({
        from: Math.max(token.from, lineStart) - lineStart,
        to: Math.min(token.to, end) - lineStart,
        tag: token.tag,
      }));
    start = end + 1;
    return { number: first + offset, text, marks };
  });
}

/** For each line of the file at `path`, the record whose anchor stands on it, the narrowest first. */
function ownersOf(store: Store, path: string): Map<number, Key> {
  const owners = new Map<number, { key: Key; width: number }>();
  for (const node of store.nodes) {
    if (node.anchor == null || node.anchor.path !== path) continue;
    const at = standing(node.anchor);
    if (at === null) continue;
    const width = at[1] - at[0];
    for (let line = at[0]; line <= at[1]; line++) {
      const known = owners.get(line);
      if (known === undefined || width < known.width)
        owners.set(line, { key: node.key, width });
    }
  }
  return new Map([...owners].map(([line, { key }]) => [line, key]));
}

/** A line as plain text and highlighted spans. */
function spans(line: string, marks: Token[]): (string | JSX.Element)[] {
  const parts: (string | JSX.Element)[] = [];
  let at = 0;
  for (const mark of marks) {
    if (mark.from > at) parts.push(line.slice(at, mark.from));
    parts.push(
      <span key={mark.from} className={mark.tag}>
        {line.slice(mark.from, mark.to)}
      </span>,
    );
    at = mark.to;
  }
  if (at < line.length) parts.push(line.slice(at));
  return parts;
}
