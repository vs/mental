import * as fc from "fast-check";
import { expect, test } from "vitest";
import {
  type Block,
  CODE_PER_PART,
  type Inline,
  isMarkdown,
  MOST_COLORED,
  MOST_LED,
  MOST_NESTED,
  MOST_PARTS,
  pageOf,
} from "../ui/state/markdown.ts";

const blocksOf = (text: string) => pageOf(text).blocks;
const paragraph = (...parts: Inline[]) => ({ kind: "paragraph", parts });

test.each([
  ["README.md", true],
  ["docs/guide.markdown", true],
  ["README.MD", true],
  ["md", false],
  ["notes.md.py", false],
  ["page.mdx", false],
])("tells by its name whether %s is Markdown", (path, expected) => {
  expect(isMarkdown(path)).toBe(expected);
});

test.each<[string, string, unknown[]]>([
  ["a paragraph", "Plain words", [paragraph("Plain words")]],
  [
    "headings of each level",
    "# One\n###### Six\n\nTwo\n---",
    [
      { kind: "heading", level: 1, parts: ["One"] },
      { kind: "heading", level: 6, parts: ["Six"] },
      { kind: "heading", level: 2, parts: ["Two"] },
    ],
  ],
  [
    "a quote",
    "> Said\n> so",
    [{ kind: "quote", blocks: [paragraph("Said\nso")] }],
  ],
  [
    "a tight list",
    "- one\n- two",
    [
      {
        kind: "list",
        start: undefined,
        isLoose: false,
        items: [
          { isDone: undefined, blocks: [paragraph("one")] },
          { isDone: undefined, blocks: [paragraph("two")] },
        ],
      },
    ],
  ],
  [
    "a loose list with numbers",
    "3. one\n\n4. two",
    [
      {
        kind: "list",
        start: 3,
        isLoose: true,
        items: [
          { isDone: undefined, blocks: [paragraph("one")] },
          { isDone: undefined, blocks: [paragraph("two")] },
        ],
      },
    ],
  ],
  [
    "a list that is loose within an item",
    "- one\n\n  more",
    [
      {
        kind: "list",
        start: undefined,
        isLoose: true,
        items: [
          {
            isDone: undefined,
            blocks: [paragraph("one"), paragraph("more")],
          },
        ],
      },
    ],
  ],
  [
    "tasks",
    "- [x] one\n- [ ] two",
    [
      {
        kind: "list",
        start: undefined,
        isLoose: false,
        items: [
          { isDone: true, blocks: [paragraph("one")] },
          { isDone: false, blocks: [paragraph("two")] },
        ],
      },
    ],
  ],
  [
    "code with its language",
    "```Python title\nx = 1\n```\n\n    plain",
    [
      { kind: "code", language: "python", text: "x = 1" },
      { kind: "code", language: "", text: "plain" },
    ],
  ],
  [
    "a table, whose rows can be shorter and longer than its head",
    "|a|b|\n|-|:-:|\n|1|\n|1|2|3|",
    [
      {
        kind: "table",
        aligned: [null, "center"],
        head: [["a"], ["b"]],
        rows: [[["1"]], [["1"], ["2"], ["3"]]],
      },
    ],
  ],
  ["a rule", "one\n\n***", [paragraph("one"), { kind: "rule" }]],
  [
    "HTML as its text",
    "<script>alert(1)</script>\n\n<!-- note -->\n\na <b onclick=x>b</b> &lt;i&gt;",
    [
      { kind: "raw", text: "<script>alert(1)</script>" },
      { kind: "raw", text: "<!-- note -->" },
      paragraph(
        "a ",
        { kind: "raw", text: "<b onclick=x>" },
        "b",
        { kind: "raw", text: "</b>" },
        " <i>",
      ),
    ],
  ],
  [
    "emphasis, code and line breaks",
    "*a* **b** ~~c~~ `d`\\\ne",
    [
      paragraph(
        { kind: "emphasis", parts: ["a"] },
        " ",
        { kind: "strong", parts: ["b"] },
        " ",
        { kind: "deleted", parts: ["c"] },
        " ",
        { kind: "code", text: "d" },
        { kind: "break" },
        "e",
      ),
    ],
  ],
  [
    "links, also by reference and without marks",
    "[a](b.md 'c') [d][e] <https://f.g> www.h.i\n\n[e]: j.md\n[e]: k.md",
    [
      paragraph(
        { kind: "link", address: "b.md", parts: ["a"] },
        " ",
        { kind: "link", address: "j.md", parts: ["d"] },
        " ",
        { kind: "link", address: "https://f.g", parts: ["https://f.g"] },
        " ",
        { kind: "link", address: "http://www.h.i", parts: ["www.h.i"] },
      ),
    ],
  ],
  [
    "images, also by reference and without a text",
    "![a](b.png)![c]![](d.png)\n\n> [c]: e.png",
    [
      paragraph(
        { kind: "image", address: "b.png", text: "a" },
        { kind: "image", address: "e.png", text: "c" },
        { kind: "image", address: "d.png", text: "" },
      ),
      { kind: "quote", blocks: [] },
    ],
  ],
  ["a reference to nothing as its text", "[a][b]", [paragraph("[a][b]")]],
])("reads %s", (_, text, expected) => {
  expect(blocksOf(text)).toEqual(expected);
});

test.each<[string, string, string | undefined, unknown[]]>([
  ["between lines", "---\na: b\n---\nc", "a: b\n", [paragraph("c")]],
  ["alone", "---\na: b\n---", "a: b\n", []],
  ["with a comment first", "---\n# a\nb: c\n---\n", "# a\nb: c\n", []],
  ["with a quoted key", '---\n"a b": c\n---\n', '"a b": c\n', []],
  ["with a key alone in its line", "---\na:\n- b\n---\n", "a:\n- b\n", []],
  [
    "with old line ends",
    "---\ra: b\r---\rc\r\rd",
    "a: b\n",
    [paragraph("c"), paragraph("d")],
  ],
  [
    "not from a page that starts with a rule and a title",
    "---\n# a\n\nb\n\n***\n---\n",
    undefined,
    [
      { kind: "rule" },
      { kind: "heading", level: 1, parts: ["a"] },
      paragraph("b"),
      { kind: "rule" },
      { kind: "rule" },
    ],
  ],
  [
    "with Windows line ends",
    "---\r\na: b\r\n---\r\nc",
    "a: b\n",
    [paragraph("c")],
  ],
  [
    "not from a rule",
    "---\n\na: b\n\n---\n",
    undefined,
    [{ kind: "rule" }, paragraph("a: b"), { kind: "rule" }],
  ],
  [
    "not without an end",
    "---\na: b",
    undefined,
    [{ kind: "rule" }, paragraph("a: b")],
  ],
  [
    "not after a line",
    "\n---\na: b\n***",
    undefined,
    [{ kind: "rule" }, paragraph("a: b"), { kind: "rule" }],
  ],
])("tells front matter %s", (_, text, frontMatter, blocks) => {
  expect(pageOf(text)).toEqual({ frontMatter, blocks, notes: [] });
});

test.each<[string, string, unknown]>([
  [
    "with a title",
    "> [!NOTE] A *title*\n> Body",
    {
      name: "note",
      title: ["A ", { kind: "emphasis", parts: ["title"] }],
      blocks: [paragraph("Body")],
    },
  ],
  [
    "without a title or a body",
    "> [!my kind]",
    { name: "my kind", title: [], blocks: [] },
  ],
  [
    "folded, with a list",
    "> [!tip]- T\n> - a",
    {
      name: "tip",
      title: ["T"],
      blocks: [
        {
          kind: "list",
          start: undefined,
          isLoose: false,
          items: [{ isDone: undefined, blocks: [paragraph("a")] }],
        },
      ],
    },
  ],
  [
    "whose title ends in a hard break",
    "> [!tip]+ T\\\n> b",
    { name: "tip", title: ["T"], blocks: [paragraph("b")] },
  ],
  [
    "with a callout in it",
    "> [!a]\n> > [!b]",
    {
      name: "a",
      title: [],
      blocks: [{ kind: "callout", name: "b", title: [], blocks: [] }],
    },
  ],
])("reads a callout %s", (_, text, expected) => {
  expect(blocksOf(text)).toEqual([
    { kind: "callout", ...(expected as object) },
  ]);
});

test.each([
  "> a [!note]",
  "> [!]",
  "> *[!note]*",
  "> - [!note]",
  ">",
  "[!note]",
])("reads no callout in %s", (text) => {
  expect(JSON.stringify(blocksOf(text))).not.toContain("callout");
});

test("numbers footnotes by their first marks, and lists those without any", () => {
  const text = [
    "a[^x] b[^y] c[^x] d[^none]",
    "[^idle]: Idle, see[^y].",
    "[^y]: Why, see[^deep].",
    "[^x]: Ex",
    "[^x]: Twice",
    "> [^deep]: Deep",
  ].join("\n\n");
  const mark = (note: number, use: number): Inline => ({
    kind: "mark",
    note,
    use,
  });
  expect(pageOf(text)).toEqual({
    frontMatter: undefined,
    blocks: [
      paragraph(
        "a",
        mark(1, 1),
        " b",
        mark(2, 1),
        " c",
        mark(1, 2),
        " d[^none]",
      ),
      { kind: "quote", blocks: [] },
    ],
    notes: [
      { uses: 2, blocks: [paragraph("Ex")] },
      { uses: 2, blocks: [paragraph("Why, see", mark(3, 1), ".")] },
      { uses: 1, blocks: [paragraph("Deep")] },
      { uses: 0, blocks: [paragraph("Idle, see", mark(2, 2), ".")] },
    ],
  });
});

const quotes = (count: number) => `${"> ".repeat(count)}a`;
const lists = (count: number) => `${"- ".repeat(count)}a`;
const strong = (count: number) => `${"**".repeat(count)}a${"**".repeat(count)}`;

test.each<[number, (count: number) => string, string]>([
  [MOST_NESTED - 1, quotes, "a"],
  [MOST_NESTED, quotes, "a"],
  [MOST_NESTED + 1, quotes, "> a"],
  [MOST_NESTED + 2, quotes, "> > a"],
  [MOST_NESTED - 1, lists, "a"],
  [MOST_NESTED, lists, "a"],
  [MOST_NESTED + 1, lists, "- a"],
  [MOST_NESTED - 1, strong, "a"],
  [MOST_NESTED, strong, "a"],
  [MOST_NESTED + 1, strong, "**a**"],
])(
  "shows what is nested %i deep as its source beyond the limit",
  (count, make, innermost) => {
    const { blocks } = pageOf(make(count));
    expect(textsIn(blocks)).toEqual([innermost]);
  },
);

/** A part, whatever its kind, with what any kind can hold. */
interface Part {
  kind?: string;
  text?: string;
  address?: string;
  language?: string;
  name?: string;
  parts?: Inline[];
  title?: Inline[];
  blocks?: Block[];
  items?: { blocks: Block[] }[];
  head?: Inline[][];
  rows?: Inline[][][];
}

const isText = (part: Block | Inline): part is string =>
  typeof part === "string";

function within(part: Exclude<Block | Inline, string>): (Block | Inline)[] {
  const { parts, title, blocks, items, head, rows }: Part = part;
  return [
    ...(parts ?? []),
    ...(title ?? []),
    ...(blocks ?? []),
    ...(items ?? []).flatMap((item) => item.blocks),
    ...(head ?? []).flat(),
    ...(rows ?? []).flat(2),
  ];
}

/** All that the parts say, with what a link, a callout and code are called. */
function textsIn(parts: (Block | Inline)[]): string[] {
  return parts.flatMap((part) => {
    if (isText(part)) return [part];
    const { text, address, language, name }: Part = part;
    const own = [text, address, language, name].filter((each) => each);
    return [...(own as string[]), ...textsIn(within(part))];
  });
}

function depthOf(parts: (Block | Inline)[]): number {
  const depths = parts.map((part) =>
    isText(part) ? 0 : 1 + depthOf(within(part)),
  );
  return Math.max(0, ...depths);
}

const textsOn = (text: string) => {
  const { frontMatter, blocks, notes } = pageOf(text);
  const all = [...blocks, ...notes.flatMap((note) => note.blocks)];
  expect(depthOf(all)).toBeLessThanOrEqual(2 * MOST_NESTED + 6);
  return [frontMatter ?? "", ...textsIn(all)];
};

const MARKS = [
  ..."\n\n\n  \t*_~`>#-+|[]()!<:.=",
  ..."**|~~|```|---|\n---\n|\n\n|> |- |1. |- [ ] |[!note]|](|<b>|<!--|-->|| - |\n|-|-|\n|[^1]|www.|![".split(
    "|",
  ),
];

/** Pieces of Markdown between words that each stand in the text once. */
const textsOf = (marks: string[]) =>
  fc
    .array(fc.tuple(fc.constantFrom(...marks), fc.boolean()), { maxLength: 80 })
    .map((pieces) =>
      pieces
        .map(([mark, says], at) => (says ? `${mark}w${at}w` : mark))
        .join(""),
    );

test("shows nothing that isn't in the text", async () => {
  await fc.assert(
    fc.property(textsOf(MARKS), (text) => {
      for (const word of textsOn(text).join(" ").split(/\s+/)) {
        const own = word.replace(/^http:\/\//, "").toLowerCase();
        expect(text.toLowerCase()).toContain(own);
      }
    }),
    { numRuns: 2_000 },
  );
});

/** Without what a page leaves out: definitions, and what is said beside code. */
const SHOWN_MARKS = MARKS.filter((mark) => !/[:~`]|\]\(|!\[/.test(mark));

test("shows every word of the text", async () => {
  await fc.assert(
    fc.property(textsOf(SHOWN_MARKS), (text) => {
      const shown = textsOn(text).join(" ");
      for (const word of text.match(/w\d+w/g) ?? []) {
        expect(shown).toContain(word);
      }
    }),
    { numRuns: 2_000 },
  );
});

test("gives a page for any text", async () => {
  await fc.assert(
    fc.property(fc.string({ unit: "binary", maxLength: 300 }), (text) => {
      expect(textsOn(text)).toBeInstanceOf(Array);
    }),
    { numRuns: 1_000 },
  );
});

const codes = (length: number, count: number) =>
  `\`\`\`py\n${"1".repeat(length)}\n\`\`\`\n`.repeat(count);

test("reads a text of as many parts as a page can have, and no more", () => {
  // Colored code counts by its length, and a rule is one part.
  const length = (MOST_PARTS / 5 - 1) * CODE_PER_PART;
  const most = codes(length, 5);
  const oneLess = codes(length, 4) + codes(length - CODE_PER_PART, 1);
  expect(blocksOf(oneLess)).toHaveLength(5);
  expect(blocksOf(most)).toHaveLength(5);
  expect(blocksOf(`${oneLess}***`)).toHaveLength(6);
  expect(() => pageOf(`${most}***`)).toThrow("too many parts");
});

test("counts long code, which is plain, as one part", () => {
  expect(() => pageOf(codes(MOST_COLORED, 5))).toThrow("too many parts");
  expect(blocksOf(codes(MOST_COLORED + 1, 5))).toHaveLength(5);
});

test("repeats the address of a definition up to a length in all", () => {
  const address = "x".repeat(MOST_LED / 100);
  const marks = (count: number) => `[a]: ${address}\n\n${"[a] ".repeat(count)}`;
  for (const count of [99, 100]) {
    expect(JSON.stringify(blocksOf(marks(count))).split(address)).toHaveLength(
      count + 1,
    );
  }
  expect(() => pageOf(marks(101))).toThrow("too long");
  expect(() => pageOf(marks(101).replaceAll("[a] ", "![a] "))).toThrow(
    "too long",
  );
});
