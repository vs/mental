import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { anchorsOf, type Heading } from "./anchors.ts";
import { brokenUp, layoutCost } from "./page-text.ts";

/** How deep quotes and lists are shown in one another, and marks in a line. */
export const MOST_NESTED = 16;

export type Inline =
  | string
  /** Raw is what is shown as it stands in the file. */
  | {
      kind: "emphasis" | "strong" | "deleted" | "code" | "raw";
      parts: Inline[];
    }
  | { kind: "break" }
  /** A long word, which can break between its pieces too. */
  | { kind: "long"; pieces: string[] }
  | { kind: "link"; address: string; parts: Inline[] }
  /** The parts are what stands for it. */
  | { kind: "image"; address: string; alt: string; parts: Inline[] }
  /** Leads to a footnote. `use` counts the marks of the same one. */
  | { kind: "mark"; note: number; use: number };

/** Those of the file that a block stands on, counted from 0. */
export interface Lines {
  first: number;
  /** The one after the last. */
  end: number;
}

export interface Callout {
  kind: "callout";
  /** Of the title. */
  lines: Lines;
  name: string;
  title: Inline[];
  blocks: Block[];
}

export interface List {
  kind: "list";
  /** Without it, the list has no numbers. */
  start: number | undefined;
  isLoose: boolean;
  items: { isDone: boolean | undefined; blocks: Block[] }[];
}

export interface Table {
  kind: "table";
  lines: Lines;
  aligned: ("left" | "right" | "center" | null)[];
  head: Inline[][];
  rows: Inline[][][];
}

export type Block =
  | { kind: "paragraph"; lines: Lines; parts: Inline[] }
  | {
      kind: "heading";
      lines: Lines;
      level: 1 | 2 | 3 | 4 | 5 | 6;
      parts: Inline[];
    }
  | { kind: "quote"; blocks: Block[] }
  | Callout
  | List
  | { kind: "code"; lines: Lines; language: string; text: string }
  | Table
  | { kind: "rule"; lines: Lines }
  /** What is shown as it stands in the file. */
  | { kind: "raw"; lines: Lines; text: string };

export interface Footnote {
  /** How many marks lead to it. */
  uses: number;
  blocks: Block[];
}

export interface MarkdownPage {
  frontMatter: string | undefined;
  blocks: Block[];
  notes: Footnote[];
  /** The line of each heading that isn't in a footnote, by its anchor. */
  anchors: Map<string, number>;
  /** Of the file. */
  lineCount: number;
}

export const isMarkdown = (path: string) => /\.(md|markdown)$/i.test(path);

/** A page of more parts can keep the window from answering for over a second. */
export const MOST_PARTS = 100_000;
/** In characters, of the addresses that links and images take from definitions. */
export const MOST_LED = 2_000_000;
/** Of colored code. */
export const CODE_PER_PART = 5;
/** What a change of script, of direction or to an emoji costs. */
const PARTS_PER_CHANGE = 4;
const PARTS_PER_TEXT_EMOJI = 100;
const FOREIGN_PER_PART = 20;
/** A block costs the square of its characters beyond ASCII by this, as well. */
const FOREIGN_PER_ROOT = 400;
/** A longer block of code is plain. */
export const MOST_COLORED = 100_000;

/**
 * Fails on a text of more parts or longer addresses, and on one nested so deep
 * that its parser runs out of stack.
 */
export function pageOf(source: string): MarkdownPage {
  const whole = source.replace(/\r\n?/g, "\n");
  const [head = "", frontMatter] = FRONT_MATTER.exec(whole) ?? [];
  const text = whole.slice(head.length);
  const root = fromMarkdown(text, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  });
  const file: File = {
    text,
    above: lineCountOf(head) - 1,
    ...gather(root),
    foreign: 0,
    led: 0,
    headings: [],
    notes: new Map(),
  };
  countBlock(file, frontMatter ?? "");
  const blocks = blocksOf(file, root.children);
  const anchors = anchorsOf(file.headings);
  readNotes(file);
  for (const id of file.noted.keys()) noteOf(file, id);
  readNotes(file);
  const notes = [...file.notes.values()].map(({ uses, blocks }) => ({
    uses,
    blocks,
  }));
  return {
    frontMatter,
    blocks,
    notes,
    anchors,
    lineCount: lineCountOf(whole),
  };
}

const lineCountOf = (text: string) => text.split("\n").length;

/** Starts with a key and its colon, after comments at most. */
const FRONT_MATTER =
  /^---[ \t]*\n(?=(?:#[^\n]*\n)*["'\p{L}_][^\n:]*:\s)(.*?\n)---[ \t]*(?:\n|$)/su;

type Root = ReturnType<typeof fromMarkdown>;
type Node = Root["children"][number];
type NodeOf<Type extends Node["type"]> = Extract<Node, { type: Type }>;
type Noted = NodeOf<"footnoteDefinition">;

interface File {
  /** Without the front matter. */
  text: string;
  /** The lines of the front matter. */
  above: number;
  /** What the page costs, as far as the file is read. */
  parts: number;
  /** Characters beyond ASCII in the block that is read. */
  foreign: number;
  /** Where links and images lead that name a definition. */
  addresses: Map<string, string>;
  /** The length of those that links and images have taken. */
  led: number;
  /** In the order of the file, before those in footnotes. */
  headings: Heading[];
  noted: Map<string, Noted>;
  /** In the order of their first marks, as far as the file is read. */
  notes: Map<string, Footnote & { number: number }>;
}

/** Definitions can stand anywhere, and the first of a name counts. */
function gather(root: Root): Pick<File, "addresses" | "noted" | "parts"> {
  const addresses: File["addresses"] = new Map();
  const noted: File["noted"] = new Map();
  const left: Node[] = [...root.children].reverse();
  let parts = 0;
  for (let node = left.pop(); node; node = left.pop()) {
    parts += partsOf(node);
    checkParts(parts);
    if (node.type === "definition" && !addresses.has(node.identifier)) {
      addresses.set(node.identifier, node.url);
    }
    if (node.type === "footnoteDefinition" && !noted.has(node.identifier)) {
      noted.set(node.identifier, node);
    }
    if ("children" in node) {
      for (const child of node.children.toReversed()) left.push(child);
    }
  }
  return { addresses, noted, parts };
}

function checkParts(parts: number): void {
  if (parts > MOST_PARTS) throw new RangeError("The text has too many parts.");
}

function partsOf(node: Node): number {
  const isColored = node.type === "code" && node.value.length <= MOST_COLORED;
  return isColored ? 1 + node.value.length / CODE_PER_PART : 1;
}

/** Counts a text of the block that is read, as it is drawn. */
function countText(file: File, text: string): void {
  const { changes, symbols, textEmoji, foreign } = layoutCost(text);
  file.parts += changes * PARTS_PER_CHANGE + symbols;
  file.parts += textEmoji * PARTS_PER_TEXT_EMOJI;
  file.parts -= costOf(file.foreign);
  file.foreign += foreign;
  file.parts += costOf(file.foreign);
  checkParts(file.parts);
}

const costOf = (foreign: number) =>
  foreign / FOREIGN_PER_PART + (foreign / FOREIGN_PER_ROOT) ** 2;

function countBlock(file: File, text: string): string {
  file.foreign = 0;
  countText(file, text);
  return text;
}

/** A note can have marks of others, which are then read too. */
function readNotes(file: File): void {
  for (const [id, note] of file.notes) {
    if (note.blocks.length > 0) continue;
    note.blocks = blocksOf(file, (file.noted.get(id) as Noted).children);
  }
}

function noteOf({ notes }: File, id: string) {
  const number = notes.size + 1;
  const note = notes.get(id) ?? { number, uses: 0, blocks: [] };
  notes.set(id, note);
  return note;
}

function markOf(file: File, id: string): Inline {
  const note = noteOf(file, id);
  note.uses += 1;
  return { kind: "mark", note: note.number, use: note.uses };
}

function blocksOf(file: File, nodes: Node[], depth = 0): Block[] {
  return nodes
    .filter(({ type }) => !/definition$/i.test(type))
    .map((node) => blockOf(file, node, depth));
}

function blockOf(file: File, node: Node, depth: number): Block {
  const lines = linesOf(file, node);
  switch (node.type) {
    case "paragraph":
      return { kind: "paragraph", lines, parts: lineOf(file, node.children) };
    case "heading": {
      const parts = lineOf(file, node.children);
      file.headings.push({ text: plainText(parts), line: lines.first });
      return { kind: "heading", lines, level: node.depth, parts };
    }
    case "blockquote":
      if (depth === MOST_NESTED)
        return rawOf(file, lines, sourceOf(file, node));
      return quoteOf(blocksOf(file, node.children, depth + 1));
    case "list":
      if (depth === MOST_NESTED)
        return rawOf(file, lines, sourceOf(file, node));
      return listOf(file, node, depth + 1);
    case "code": {
      const language = (node.lang ?? "").toLowerCase();
      const text = countBlock(file, node.value);
      const within = linesWithin(file, node, text);
      return { kind: "code", lines: within, language, text };
    }
    case "table":
      return tableOf(file, lines, node);
    case "thematicBreak":
      return { kind: "rule", lines };
    default:
      return rawOf(file, lines, (node as NodeOf<"html">).value);
  }
}

const rawOf = (file: File, lines: Lines, text: string): Block => ({
  kind: "raw",
  lines,
  text: countBlock(file, text),
});

/** The parser gives one to all but what it finds within a text. */
const placeOf = ({ position }: Node) =>
  position as NonNullable<Node["position"]>;

function linesOf({ above }: File, node: Node): Lines {
  const { start, end } = placeOf(node);
  return { first: above + start.line - 1, end: above + end.line };
}

/** The lines of a code's text, which starts below its fence if it has one. */
function linesWithin(file: File, node: Node, text: string): Lines {
  const { first, end } = linesOf(file, node);
  const isFenced = /^[`~]/.test(sourceOf(file, node));
  const start = isFenced ? Math.min(first + 1, end - 1) : first;
  return { first: start, end: start + lineCountOf(text) };
}

function sourceOf({ text }: File, node: Node): string {
  const { start, end } = placeOf(node);
  return text.slice(start.offset, end.offset);
}

const CALLOUT = /^\[!([^\]\n]+)\][+-]?[ \t]*/;

/** A quote, or a callout if it starts with the name of one. */
function quoteOf(blocks: Block[]): Block {
  const [first, ...rest] = blocks;
  if (first?.kind !== "paragraph") return { kind: "quote", blocks };
  const { lines, parts } = first;
  const [start, ...others] = parts;
  const [mark, name] =
    CALLOUT.exec(typeof start === "string" ? start : "") ?? [];
  if (!mark || !name) return { kind: "quote", blocks };
  const [title, body] = atLineEnd([
    (start as string).slice(mark.length),
    ...others,
  ]);
  const below = lines.first + 1;
  const paragraph: Block = {
    kind: "paragraph",
    lines: { ...lines, first: below },
    parts: body,
  };
  return {
    kind: "callout",
    lines: { ...lines, end: below },
    name: name.toLowerCase(),
    title,
    blocks: body.length > 0 ? [paragraph, ...rest] : rest,
  };
}

/** What is on the first line, and what is below. */
function atLineEnd(parts: Inline[]): [Inline[], Inline[]] {
  const at = parts.findIndex((part) =>
    typeof part === "string" ? part.includes("\n") : part.kind === "break",
  );
  const last = parts[at];
  if (last === undefined) return [parts.filter(Boolean), []];
  const [before, ...after] = typeof last === "string" ? last.split("\n") : [""];
  return [
    [...parts.slice(0, at), before as string].filter(Boolean),
    [after.join("\n"), ...parts.slice(at + 1)].filter(Boolean),
  ];
}

function listOf(file: File, node: NodeOf<"list">, depth: number): List {
  const { ordered, start, spread, children } = node;
  return {
    kind: "list",
    start: ordered ? (start as number) : undefined,
    isLoose: Boolean(spread) || children.some((item) => item.spread),
    items: children.map((item) => ({
      isDone: item.checked ?? undefined,
      blocks: blocksOf(file, item.children, depth),
    })),
  };
}

/** Each line has as many cells as the longest, so that no text is left out. */
function tableOf(
  file: File,
  lines: Lines,
  { align, children }: NodeOf<"table">,
): Table {
  const widest = children.reduce(
    (most, row) => Math.max(most, row.children.length),
    0,
  );
  for (const row of children) file.parts += widest - row.children.length;
  checkParts(file.parts);
  const [head, ...rows] = children.map(({ children: cells }) =>
    Array.from({ length: widest }, (_, at) =>
      lineOf(file, cells[at]?.children ?? []),
    ),
  ) as [Inline[][], ...Inline[][][]];
  const aligned = align as Table["aligned"];
  return { kind: "table", lines, aligned, head, rows };
}

/** The text of a block. */
function lineOf(file: File, nodes: Node[]): Inline[] {
  file.foreign = 0;
  return inlinesOf(file, nodes, 0);
}

function inlinesOf(file: File, nodes: Node[], depth: number): Inline[] {
  return nodes.flatMap((node) => inlineOf(file, node, depth));
}

function textOf(file: File, text: string): Inline[] {
  countText(file, text);
  return brokenUp(text).map((part) => {
    if (typeof part === "string") return part;
    // Letters that join are shaped again where a line breaks.
    countText(file, part.join(""));
    return { kind: "long", pieces: part };
  });
}

/** Without what stands for an image, a mark or HTML. */
function plainText(parts: Inline[]): string {
  return parts
    .map((part) => {
      if (typeof part === "string") return part;
      if (part.kind === "long") return part.pieces.join("");
      if (part.kind === "raw" || part.kind === "image") return "";
      return "parts" in part ? plainText(part.parts) : "";
    })
    .join("");
}

/** Each is copied on the way to the window, whose memory a small file could fill. */
function addressOf(file: File, id: string): string {
  const address = file.addresses.get(id) as string;
  file.led += address.length;
  if (file.led > MOST_LED) throw new RangeError("The addresses are too long.");
  return address;
}

function inlineOf(file: File, node: Node, depth: number): Inline | Inline[] {
  switch (node.type) {
    case "emphasis":
    case "strong":
    case "delete": {
      if (depth === MOST_NESTED) {
        return { kind: "raw", parts: textOf(file, sourceOf(file, node)) };
      }
      const kind = node.type === "delete" ? "deleted" : node.type;
      return { kind, parts: inlinesOf(file, node.children, depth + 1) };
    }
    case "inlineCode":
      return { kind: "code", parts: textOf(file, node.value) };
    case "break":
      return { kind: "break" };
    // None stands in another, so they need no limit.
    case "link":
    case "linkReference": {
      const parts = inlinesOf(file, node.children, depth);
      const address =
        node.type === "link" ? node.url : addressOf(file, node.identifier);
      return { kind: "link", address, parts };
    }
    case "image":
    case "imageReference": {
      const address =
        node.type === "image" ? node.url : addressOf(file, node.identifier);
      const isInAddress = address.toLowerCase().startsWith("data:");
      const alt = node.alt || (isInAddress ? "" : address) || "Image";
      return { kind: "image", address, alt, parts: textOf(file, alt) };
    }
    case "footnoteReference":
      return markOf(file, node.identifier);
    case "html":
      return { kind: "raw", parts: textOf(file, node.value) };
    default:
      return textOf(file, (node as NodeOf<"text">).value);
  }
}
