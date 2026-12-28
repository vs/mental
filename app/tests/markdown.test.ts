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
import { MOST_UNBROKEN } from "../ui/state/page-text.ts";

/** The page without where its blocks stand, which has its own tests. */
function partsOf(text: string) {
  const { frontMatter, blocks, notes } = pageOf(text);
  const leaveOut = (key: string, value: unknown) =>
    key === "lines" ? undefined : value;
  const parts = JSON.parse(JSON.stringify({ blocks, notes }, leaveOut));
  return { frontMatter, ...parts };
}
const blocksOf = (text: string): Block[] => partsOf(text).blocks;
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
    "a table with a cell in each column, however many a line has",
    "|a|b|\n|-|:-:|\n|1|\n|1|2|3|",
    [
      {
        kind: "table",
        aligned: [null, "center"],
        head: [["a"], ["b"], []],
        rows: [
          [["1"], [], []],
          [["1"], ["2"], ["3"]],
        ],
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
        { kind: "raw", parts: ["<b onclick=x>"] },
        "b",
        { kind: "raw", parts: ["</b>"] },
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
        { kind: "code", parts: ["d"] },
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
    "images, also by reference, without a text and without anything",
    "![a](b.png)![c]![](d.png)![]()\n\n> [c]: e.png",
    [
      paragraph(
        { kind: "image", address: "b.png", alt: "a", parts: ["a"] },
        { kind: "image", address: "e.png", alt: "c", parts: ["c"] },
        { kind: "image", address: "d.png", alt: "d.png", parts: ["d.png"] },
        { kind: "image", address: "", alt: "Image", parts: ["Image"] },
      ),
      { kind: "quote", blocks: [] },
    ],
  ],
  [
    "an image that holds itself, without its bytes as its text",
    "![](data:image/png;base64,AAAA)![](DATA:,a)![a](data:,b)",
    [
      paragraph(
        {
          kind: "image",
          address: "data:image/png;base64,AAAA",
          alt: "Image",
          parts: ["Image"],
        },
        { kind: "image", address: "DATA:,a", alt: "Image", parts: ["Image"] },
        { kind: "image", address: "data:,b", alt: "a", parts: ["a"] },
      ),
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
  expect(partsOf(text)).toEqual({ frontMatter, blocks, notes: [] });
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
  expect(partsOf(text)).toEqual({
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
/** The link stands within one of them, and the others within the link. */
const strongAroundLink = (count: number) => `**[${strong(count - 1)}](b)**`;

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
  [MOST_NESTED, strongAroundLink, "a"],
  [MOST_NESTED + 1, strongAroundLink, "**a**"],
])(
  "shows what is nested %i deep as its source beyond the limit",
  (count, make, innermost) => {
    const { blocks } = pageOf(make(count));
    expect(textsIn(blocks).at(-1)).toBe(innermost);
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

/** Those that hold no other block, and where the text of each stands. */
function placesOf(blocks: Block[]): [string, number, number][] {
  return blocks.flatMap((block): [string, number, number][] => {
    if ("lines" in block) {
      const { kind, lines } = block;
      return [
        [kind, lines.first, lines.end],
        ...(kind === "callout" ? placesOf(block.blocks) : []),
      ];
    }
    return placesOf(within(block) as Block[]);
  });
}

test.each<[string, string, [string, number, number][]]>([
  ["one line", "a", [["paragraph", 0, 1]]],
  [
    "blocks with lines between them",
    "# a\n\n\nb\nc\n\n***\n<i>\n",
    [
      ["heading", 0, 1],
      ["paragraph", 3, 5],
      ["rule", 6, 7],
      ["raw", 7, 8],
    ],
  ],
  [
    "old line ends",
    "a\r\rb\r\n\r\nc",
    [
      ["paragraph", 0, 1],
      ["paragraph", 2, 3],
      ["paragraph", 4, 5],
    ],
  ],
  ["front matter before", "---\na: 1\n---\n\nb", [["paragraph", 4, 5]]],
  [
    "items and quotes",
    "- a\n- b\n  - c\n\n> d\n> > e",
    [
      ["paragraph", 0, 1],
      ["paragraph", 1, 2],
      ["paragraph", 2, 3],
      ["paragraph", 4, 5],
      ["paragraph", 5, 6],
    ],
  ],
  [
    "callouts, whose title is a line of its own",
    "> [!a] b\n> c\n> d\n\n> [!e]\n> - f",
    [
      ["callout", 0, 1],
      ["paragraph", 1, 3],
      ["callout", 4, 5],
      ["paragraph", 5, 6],
    ],
  ],
  [
    "code, without its marks",
    "```py\na\nb\n```\n\n    c\n\n```\n```\n~~~\nd",
    [
      ["code", 1, 3],
      ["code", 5, 6],
      ["code", 8, 9],
      ["code", 10, 11],
    ],
  ],
  [
    "indented code with a line of spaces below it",
    "    a\n    \n\n- b\n\n      c\n      d\n      \n\n>     e\n>     \n",
    [
      ["code", 0, 1],
      ["paragraph", 3, 4],
      ["code", 5, 7],
      ["code", 9, 10],
    ],
  ],
  [
    "indented code that looks like a fence",
    "    ```\n    \n\n>     ```\n>     \n\n-     ~~~\n      \n",
    [
      ["code", 0, 1],
      ["code", 3, 4],
      ["code", 6, 7],
    ],
  ],
  [
    "fenced code without a last fence, or with nothing before it",
    "- ```\n  a\n\n> ~~~\n\n~~~\n\n~~~\n\n  ```\n  b\n",
    [
      ["code", 1, 3],
      ["code", 3, 4],
      ["code", 6, 7],
      ["code", 10, 11],
    ],
  ],
  ["code of a mark alone", "```", [["code", 0, 1]]],
  [
    "a table",
    "a\n\n|b|\n|-|\n|c|\n|d|",
    [
      ["paragraph", 0, 1],
      ["table", 2, 6],
    ],
  ],
  [
    "what is too deep to be read",
    `a\n\n${"> ".repeat(MOST_NESTED + 1)}b`,
    [
      ["paragraph", 0, 1],
      ["raw", 2, 3],
    ],
  ],
])("tells the lines of %s", (_, text, expected) => {
  expect(placesOf(pageOf(text).blocks)).toEqual(expected);
});

test.each([
  ["", 1],
  ["a", 1],
  ["a\n", 2],
  ["---\r\na: 1\r\n---\r\nb", 4],
])("counts the lines of %j", (text, expected) => {
  expect(pageOf(text).lineCount).toBe(expected);
});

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

/** What each block shows, and the lines of the text it says it stands on. */
function saidOn(text: string, blocks: Block[]): [string, string][] {
  const all = text.split("\n");
  return blocks.flatMap((block): [string, string][] => {
    if (!("lines" in block)) return saidOn(text, within(block) as Block[]);
    const { first, end } = block.lines;
    const own = block.kind === "callout" ? block.title : [block];
    return [
      [textsIn(own).join(" "), all.slice(first, end).join("\n")],
      ...(block.kind === "callout" ? saidOn(text, block.blocks) : []),
    ];
  });
}

test("each block stands on the lines of its text, in their order", async () => {
  await fc.assert(
    fc.property(textsOf(SHOWN_MARKS), (text) => {
      const { blocks, lineCount } = pageOf(text);
      for (const [shown, source] of saidOn(text, blocks)) {
        for (const word of shown.match(/w\d+w/g) ?? []) {
          expect(source).toContain(word);
        }
      }
      const places = placesOf(blocks);
      const starts = places.map(([, first]) => first);
      expect(starts).toEqual(starts.toSorted((one, other) => one - other));
      for (const [, first, end] of places) {
        expect(end).toBeGreaterThan(first);
        expect(end).toBeLessThanOrEqual(lineCount);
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

test("counts the cells that lines of a table leave out", () => {
  const wide = `|${"a|".repeat(200)}`;
  // In a table of a line of 200, each line of one cell has 200 too.
  const table = (count: number) => `|a|\n|-|\n${wide}${"\n|b|".repeat(count)}`;
  // The table and its two first lines, with 200 cells each and 201 texts.
  const most = Math.floor((MOST_PARTS - 604) / 202);
  expect(blocksOf(table(most))).toHaveLength(1);
  expect(() => pageOf(table(most + 1))).toThrow("too many parts");
});

test("counts long code, which is plain, as one part", () => {
  expect(() => pageOf(codes(MOST_COLORED, 5))).toThrow("too many parts");
  expect(blocksOf(codes(MOST_COLORED + 1, 5))).toHaveLength(5);
});

const word = "x".repeat(MOST_UNBROKEN);
const broken: Inline = { kind: "long", pieces: [word, "y"] };

test.each<[string, string]>([
  ["a paragraph", `${word}y`],
  ["a heading", `# ${word}y`],
  ["a list", `- ${word}y`],
  ["the title of a callout", `> [!note] ${word}y`],
  ["a callout", `> [!note]\n> ${word}y`],
  ["the head of a table", `|${word}y|\n|-|`],
  ["a cell of a table", `|a|\n|-|\n|${word}y|`],
  ["a footnote", `[^a]\n\n[^a]: ${word}y`],
  ["a link", `[${word}y](a)`],
  ["what stands for an image", `![${word}y](a)`],
  ["the address of an image without a text", `![](${word}y)`],
  ["emphasis", `*${word}y*`],
  ["code in a line", `a \`${word}y\``],
])("breaks up a long word in %s", (_, text) => {
  expect(JSON.stringify(pageOf(text))).toContain(JSON.stringify(broken));
});

test.each<[string, string, string]>([
  ["HTML", `a <b c="${"x".repeat(MOST_UNBROKEN)}">`, 'xxx">'],
  ["what is nested too deep", strong(60), "*".repeat(77)],
])("breaks up a long word in %s within a line", (_, text, end) => {
  const all = JSON.stringify(blocksOf(text));
  expect(all).toContain('{"kind":"long"');
  expect(all).toContain(`"${end.replaceAll('"', '\\"')}"]}`);
});

test("leaves the text of a block of code whole, whose lines don't wrap", () => {
  const text = `${word}y`;
  expect(blocksOf(`\`\`\`\n${text}\n\`\`\`\n\n<!--${text}-->`)).toEqual([
    { kind: "code", language: "", text },
    { kind: "raw", text: `<!--${text}-->` },
  ]);
});

/** Of a script whose lines break anywhere, so that they make no long word. */
const letters = (count: number) => "你".repeat(count);
/** The most that costs, with these parts beside it, no more than a page can. */
function mostOf(costOf: (count: number) => number, beside: number): number {
  let count = 0;
  while (beside + costOf(count + 1) <= MOST_PARTS) count += 1;
  return count;
}
/** Of code that is too long for colors, which cost too. */
const long = "x".repeat(MOST_COLORED);
const costOfLetters = (count: number) => count / 20 + (count / 400) ** 2;

const costOfChanges = (count: number) => 2 * 4 * count + costOfLetters(count);

test.each<[string, (text: string) => string, number]>([
  // The paragraph and its text are two parts.
  ["a line", (text) => text, 2],
  ["code", (text) => `~~~\n${long}${text}\n~~~`, 1],
  ["HTML", (text) => `<!--${text}-->`, 1],
  ["front matter", (text) => `---\na: ${text}\n---\n`, 0],
])("limits the changes of script in %s", (_, make, beside) => {
  const most = mostOf(costOfChanges, beside);
  expect(() => pageOf(make(`a${"שa ".repeat(most)}`))).not.toThrow();
  expect(() => pageOf(make(`a${"שa ".repeat(most + 1)}`))).toThrow(
    "too many parts",
  );
});

test.each<[string, string, number]>([
  ["symbols", "∀", 1],
  ["emoji", "😀", 1 + 4],
  ["emoji to draw as text", "🗑", 1 + 100],
])("limits the %s", (_, symbol, cost) => {
  const costOf = (count: number) => cost * count + costOfLetters(count);
  const most = mostOf(costOf, 2);
  expect(() => pageOf(`${symbol} `.repeat(most))).not.toThrow();
  expect(() => pageOf(`${symbol} `.repeat(most + 1))).toThrow("too many parts");
});

test("reads a text of as many parts as a page can have, and no more", () => {
  // They take most of the parts in a short text, which is fast to read.
  const emoji = "🗑 ".repeat(800);
  const partsOfEmoji = 2 + 101 * 800 + costOfLetters(800);
  const pageWith = (parts: number) => {
    const length = (parts - partsOfEmoji - 1) * CODE_PER_PART;
    return `${emoji}\n\n${codes(length, 1)}`;
  };
  expect(blocksOf(pageWith(MOST_PARTS - 1))).toHaveLength(2);
  expect(blocksOf(pageWith(MOST_PARTS))).toHaveLength(2);
  // A rule is one part.
  expect(blocksOf(`${pageWith(MOST_PARTS - 1)}***`)).toHaveLength(3);
  expect(() => pageOf(`${pageWith(MOST_PARTS)}***`)).toThrow("too many parts");
});

test.each<[string, (letters: string) => string, number]>([
  ["a line", (letters) => letters, 2],
  ["a heading", (letters) => `# ${letters}`, 2],
  ["a line of several parts", (letters) => `*a* \`${letters}\``, 5],
  ["code", (letters) => `~~~\n${letters}\n~~~`, 1],
  ["a cell", (letters) => `|a|\n|-|\n|${letters}|`, 7],
])("limits the letters beyond ASCII in %s", (_, make, beside) => {
  const most = mostOf(costOfLetters, beside);
  expect(() => pageOf(make(letters(most)))).not.toThrow();
  expect(() => pageOf(make(letters(most + 1)))).toThrow("too many parts");
});

test("counts a long word twice, whose lines break at any letter", () => {
  const most = mostOf((count) => costOfLetters(2 * count), 2);
  expect(() => pageOf("ب".repeat(most))).not.toThrow();
  expect(() => pageOf("ب".repeat(most + 1))).toThrow("too many parts");
});

test("counts the letters beyond ASCII for each block, not for the file", () => {
  const half = letters(mostOf(costOfLetters, 10) / 2);
  expect(() => pageOf(`${half}\n\n${half}`)).not.toThrow();
  expect(() => pageOf(`${half}*${half}*${half}`)).toThrow("too many parts");
});

test("counts no letters of ASCII", () => {
  const most = mostOf(costOfLetters, 2);
  expect(() => pageOf("x".repeat(4 * most))).not.toThrow();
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
