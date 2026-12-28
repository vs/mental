import { expect, onTestFinished, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { Params, ViewState } from "../../host/contract.ts";
import { MOST_COLORED, pageOf } from "../../ui/state/markdown.ts";
import {
  contrastOn,
  forceColors,
  showIn,
  textsInSight,
} from "../support/contrast.ts";
import { shared } from "../support/recorded-host.ts";
import {
  button,
  type Disk,
  panel,
  row,
  showFiles,
  shownTab,
  tab,
  tellChanged,
} from "../support/shown-files.tsx";
import { savedTab, stateOf } from "../support/view-state.ts";

const BACK = "{Control>}-{/Control}";
const shownPage = page.getByRole("document", { name: /^Page of / });
const textbox = page.getByRole("textbox");
const shown = () => shownPage.element() as HTMLElement;
const part = (selector: string) =>
  shown().querySelector(selector) as HTMLElement;
const styleOf = (selector: string) => getComputedStyle(part(selector));

/** Opens README.md with this text and waits for its page. */
async function openPage(text: string, others: Disk = {}) {
  const host = await showFiles({ "README.md": text, ...others });
  await row("README.md").dblClick();
  await expect.element(shownPage).toHaveAttribute("aria-busy", "false");
  return host;
}

const lines = (...lines: string[]) => lines.join("\n");

test("F26 shows Markdown", async () => {
  const contacted = vi.spyOn(globalThis, "fetch");
  const title = document.title;
  const text = lines(
    ...["# Guide", "", "- dot", "", "| a |", "|---|", "| 1 |", ""],
    ...["- [x] built", "", "Told below[^1].", "", "> [!tip] Look", ""],
    ...["```py", "one = 1", "```", "", "<b onclick='x'>raw</b>", ""],
    ...["<script>document.title = 'run'</script>", ""],
    ...[
      "[bad](javascript:document.title='run') ![far](https://a.example/i.png)",
    ],
    ...["", "words\n\n".repeat(60), "[next](docs/next.md)", "", "[^1]: A note"],
  );
  const host = await openPage(text, { "docs/next.md": "# Next" });
  const seen = page.getByRole("heading", { name: "Guide" });
  await expect.element(seen).toBeVisible();
  for (const role of ["table", "note"] as const) {
    await expect.element(page.getByRole(role)).toBeVisible();
  }
  expect(part("ul li").textContent).toBe("dot");
  expect(part(".task-box").getAttribute("aria-label")).toBe("Done");
  expect(part("pre.code").textContent).toBe("one = 1");
  expect(part(".footnotes li").textContent).toBe("A note");
  expect(shown().textContent).toContain("<b onclick='x'>raw</b>");
  await page.getByRole("link", { name: "bad" }).click();
  await expect
    .element(page.getByRole("tabpanel").getByRole("alert"))
    .toMatchTextContent("start with javascript:");
  expect(shown().querySelector("img, script, b")).toBeNull();
  expect([document.title, contacted.mock.calls]).toEqual([title, []]);

  const next = page.getByRole("link", { name: "next" });
  next.element().scrollIntoView();
  const inSight = () => {
    const box = next.element().getBoundingClientRect();
    return box.top >= 0 && box.bottom <= innerHeight;
  };
  await button("Show source").click();
  await expect.element(textbox).toBeVisible();
  await button("Show page").click();
  await expect.poll(inSight).toBe(true);
  await next.click();
  await expect
    .element(page.getByRole("heading", { name: "Next" }))
    .toBeVisible();
  await button("Back").click();
  await expect.poll(inSight).toBe(true);
  expect(host.asked.map(([name]) => name)).not.toContain("web.open");
});

test("opens a Markdown file as a page, and other files as source", async () => {
  await openPage("# Read *me*", { "a.py": "one = 1" });
  await expect
    .element(page.getByRole("heading", { name: "Read me", level: 1 }))
    .toBeVisible();
  await expect.element(shownPage).toHaveAccessibleName("Page of README.md");
  await expect.element(textbox).not.toBeInTheDocument();
  await row("a.py").click();
  await expect.element(textbox).toHaveTextContent("one = 1");
  await expect.element(shownPage).not.toBeInTheDocument();
});

test("breaks long words within the column, and a copy has them whole", async () => {
  // This one takes a second for each 25,000 letters in one piece on a Mac.
  const words = "x".repeat(20_000);
  const flags = "🇫🇷".repeat(100);
  const text = `${words} ${flags}`;
  await openPage(
    lines(`# ${text}`, "", text, "", `\`${text}\``, "", `> [!tip] ${text}`),
  );
  for (const selector of ["h1", "article > p", "code", ".callout-title"]) {
    const holder = part(selector);
    getSelection()?.selectAllChildren(holder);
    expect(getSelection()?.toString().trim()).toBe(text);
    expect(holder.querySelectorAll("wbr")).toHaveLength(199 + 3);
  }
  const ends = new Map<number, number>();
  for (const { top, right } of part("article > p > .long").getClientRects()) {
    ends.set(top, Math.max(right, ends.get(top) ?? 0));
  }
  const edge = part("article > p").getBoundingClientRect().right;
  for (const end of [...ends.values()].slice(0, -1)) {
    expect(edge - end).toBeLessThan(20);
  }
  expect(shown().scrollWidth).toBe(shown().clientWidth);
});

const selectAll = () =>
  userEvent.keyboard(
    navigator.platform.startsWith("Mac")
      ? "{Meta>}a{/Meta}"
      : "{Control>}a{/Control}",
  );

test("selects all of the page and nothing else", async () => {
  await openPage("# One\n\ntwo[^1]\n\n[^1]: three");
  const selected = () => getSelection()?.toString().split(/\s+/).join(" ");
  await shownPage.click();
  await selectAll();
  expect(selected()).toBe("One two1 three");
  getSelection()?.empty();
  part("sup button").focus();
  await selectAll();
  expect(selected()).toBe("One two1 three");
});

test("leaves the rest of the window to select elsewhere", async () => {
  await openPage("# One");
  (document.activeElement as HTMLElement).blur();
  await selectAll();
  expect(getSelection()?.toString()).toContain("README.md");
});

test("draws an empty file as an empty page", async () => {
  await openPage("");
  expect(shown().textContent).toBe("");
});

test("draws each kind of block", async () => {
  await openPage(
    lines(
      ...["# One", "## Two", "### Three", "#### Four", "##### Five"],
      ...["###### Six", "", "Words", "", "> Quoted", "", "- dot", ""],
      ...["3. three", "", "1. a", "", "   b", "", "```", "code", "```"],
      ...["", "***", "", "<p>raw</p>"],
    ),
  );
  for (const [at, name] of ["One", "Two", "Three", "Four", "Five"].entries()) {
    await expect
      .element(page.getByRole("heading", { name, level: at + 1 }))
      .toBeVisible();
  }
  await expect
    .element(page.getByRole("heading", { name: "Six", level: 6 }))
    .toBeVisible();
  expect(part("p").textContent).toBe("Words");
  expect(part("blockquote").textContent).toBe("Quoted");
  expect(part("ul li").textContent).toBe("dot");
  expect((part("ol") as HTMLOListElement).start).toBe(3);
  expect(part("ol").className).toBe("loose");
  expect(part("pre.code").textContent).toBe("code");
  expect(part("hr")).not.toBeNull();
  expect(part("pre.raw").textContent).toBe("<p>raw</p>");
});

test("draws each kind of text", async () => {
  await openPage("*a* **b** ~~c~~ `d` <i>e</i>\\\nf");
  expect(part("em").textContent).toBe("a");
  expect(part("strong").textContent).toBe("b");
  expect(part("del").textContent).toBe("c");
  expect(part("p code").textContent).toBe("d");
  expect(part("p").textContent).toBe("a b c d <i>e</i>f");
  expect(part("p br")).not.toBeNull();
});

test("shows HTML as the text it is, and runs none of it", async () => {
  const written = [
    '<img src="x" onerror="document.title = \'run\'">',
    "<script>document.title = 'run'</script>",
    "<!-- a note -->",
    '<iframe src="https://a.example"></iframe>',
  ];
  const title = document.title;
  await openPage(`${written.join("\n\n")}\n\nin <b onclick="x">line</b> &lt;`);
  for (const html of written) expect(shown().textContent).toContain(html);
  expect(shown().textContent).toContain('in <b onclick="x">line</b> <');
  expect(
    shown().querySelector("img, script, iframe, b, [onclick], [onerror]"),
  ).toBeNull();
  expect(document.title).toBe(title);
});

test("shows front matter as plain text above the page", async () => {
  await openPage("---\ntitle: *A*\n---\n# Read");
  expect(part("article > :first-child").textContent).toBe("title: *A*\n");
  expect(part("em")).toBeNull();
  await expect
    .element(page.getByRole("heading", { name: "Read" }))
    .toBeVisible();
});

test("tells the state of a task", async () => {
  await openPage("- [x] built\n- [ ] tested\n- neither");
  const items = [...shown().querySelectorAll("li")];
  const boxes = items.map((item) =>
    item.querySelector("[role=img]")?.getAttribute("aria-label"),
  );
  expect(boxes).toEqual(["Done", "To do", undefined]);
  expect(items[0]?.querySelector("svg")).not.toBeNull();
  expect(items[1]?.querySelector("svg")).toBeNull();
  const box = part(".task-box").getBoundingClientRect();
  const words = part(".task p").getBoundingClientRect();
  expect(Math.abs(box.top + 8 - (words.top + 12))).toBeLessThan(2);
  expect(box.right).toBeLessThan(words.left);
});

test("draws a table with header cells and sides", async () => {
  await openPage("| a | b | c |\n|:-:|--:|---|\n| 1 | `2` | 3 |");
  const head = [...shown().querySelectorAll<HTMLElement>("th")];
  expect(head.map(({ textContent }) => textContent)).toEqual(["a", "b", "c"]);
  await expect
    .element(page.getByRole("columnheader", { name: "a" }))
    .toBeVisible();
  const cells = [...shown().querySelectorAll("td")];
  expect(cells.map((cell) => getComputedStyle(cell).textAlign)).toEqual([
    "center",
    "right",
    "left",
  ]);
  expect(cells[1]?.querySelector("code")).not.toBeNull();
});

test.for([
  ["note", "info"],
  ["tip", "accent-text"],
  ["warning", "warning"],
  ["danger", "danger"],
  ["quote", "muted-text"],
  ["made-up", "info"],
] as const)("draws a callout of the kind %s", async ([kind, color]) => {
  await openPage(`> [!${kind}] Look *here*\n> inside`);
  const callout = page.getByRole("note");
  await expect.element(callout).toHaveTextContent("Look hereinside");
  const icon = callout.getByRole("img");
  const name = kind.charAt(0).toUpperCase() + kind.slice(1);
  await expect.element(icon).toHaveAccessibleName(name);
  const probe = document.createElement("i");
  probe.style.color = `var(--${color})`;
  shown().append(probe);
  expect(getComputedStyle(icon.element()).color).toBe(
    getComputedStyle(probe).color,
  );
});

test("names a callout without a title by its kind", async () => {
  await openPage("> [!warning]-\n> hidden elsewhere\n>\n> > [!tip]\n> > deep");
  const titles = [...shown().querySelectorAll(".callout-title")];
  expect(titles.map(({ textContent }) => textContent)).toEqual([
    "Warning",
    "Tip",
  ]);
  await expect.element(page.getByText("hidden elsewhere")).toBeVisible();
  expect(part(".callout .callout").textContent).toContain("deep");
});

test("goes from a mark to its footnote and back by the keyboard", async () => {
  const far = "words\n\n".repeat(60);
  await openPage(`one[^a] two[^a]\n\n${far}[^a]: The note\n\n[^b]: Unmarked`);
  const marks = page.getByRole("button", { name: "Footnote 1", exact: true });
  (marks.nth(1).element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  const back = button("Back to mark 2 of footnote 1");
  await expect.element(back).toHaveFocus();
  expect(shown().scrollTop).toBeGreaterThan(100);
  await userEvent.keyboard("{Enter}");
  await expect.element(marks.nth(1)).toHaveFocus();
  await button("Back to mark 1 of footnote 1").click();
  await expect.element(marks.nth(0)).toHaveFocus();
  const notes = [...shown().querySelectorAll(".footnotes li")];
  expect(notes.map((note) => note.querySelectorAll("button").length)).toEqual([
    2, 0,
  ]);
  expect(notes[1]?.textContent).toBe("Unmarked");
});

test.for(["py", "python"])("colors code in %s as the source", async (name) => {
  await openPage(`\`\`\`${name}\nif True:\n    return "a"  # b\n\`\`\``, {
    "a.py": 'if True:\n    return "a"  # b',
  });
  const colorsIn = (root: Element) =>
    Object.fromEntries(
      [...root.querySelectorAll("span")].map((span) => [
        span.textContent,
        getComputedStyle(span).color,
      ]),
    );
  expect(part("pre").textContent).toBe('if True:\n    return "a"  # b');
  const inPage = colorsIn(part("pre"));
  expect(Object.keys(inPage)).toEqual(["if", "True", "return", '"a"', "# b"]);
  await row("a.py").click();
  await expect.poll(() => textbox.element().textContent).toContain("return");
  await vi.waitFor(() =>
    expect(colorsIn(textbox.element())).toMatchObject(inPage),
  );
});

test("colors Rust, and leaves other languages plain", async () => {
  await openPage(
    lines(
      ...["```rs", "fn a() {}", "```", "```cobol", "MOVE 1", "```"],
      ...["```constructor", "new", "```", "```", "none", "```"],
    ),
  );
  const colored = [...shown().querySelectorAll("pre")].map(
    (code) => code.querySelectorAll("span").length > 0,
  );
  expect(colored).toEqual([true, false, false, false]);
});

test.for([
  [MOST_COLORED - 1, true],
  [MOST_COLORED, true],
  [MOST_COLORED + 1, false],
] as const)("colors code of %i characters: %s", async ([length, isColored]) => {
  await openPage(`\`\`\`py\n1${" ".repeat(length - 1)}\n\`\`\``);
  expect(part("pre").textContent).toHaveLength(length);
  expect(part("pre span") !== null).toBe(isColored);
});

test("keeps to a centered column, and scrolls what is wider", async () => {
  const wide = "x".repeat(400);
  await openPage(
    lines(
      "words ".repeat(100),
      "",
      wide,
      "",
      ...["```", wide, "```", "", `| ${wide} | b |`, "|---|---|"],
    ),
  );
  const words = part("p").getBoundingClientRect();
  const around = shown().getBoundingClientRect();
  expect(words.width).toBe(700);
  const middle = around.left + shown().clientWidth / 2;
  expect(Math.abs((words.left + words.right) / 2 - middle)).toBeLessThan(1);
  expect(shown().scrollWidth).toBe(shown().clientWidth);
  for (const selector of ["pre", ".table"]) {
    const box = part(selector);
    expect(box.scrollWidth).toBeGreaterThan(box.clientWidth);
    box.focus();
    await expect.element(box).toHaveFocus();
  }
});

test("has the measures of a quiet page", async () => {
  await openPage("# One\n\nwords\n\n## Two\n\nmore\n\nlast\n\n> quoted");
  expect(styleOf("p").fontSize).toBe("16px");
  expect(styleOf("p").lineHeight).toBe("24px");
  expect(styleOf("p").marginTop).toBe("16px");
  expect(Number.parseFloat(styleOf("h1").fontSize)).toBeCloseTo(25.888);
  expect(styleOf("h1").fontWeight).toBe("700");
  expect(styleOf("h2").fontWeight).toBe("600");
  expect(styleOf("h2").marginTop).toBe("40px");
  expect(styleOf("blockquote").borderLeftWidth).toBe("2px");
  expect(styleOf("blockquote").backgroundColor).toBe("rgba(0, 0, 0, 0)");
});

const EVERYTHING = lines(
  ...["---", "a: 1", "---", "# One", "text *a* `b` [c](d) ![e](f) <i>[^1]"],
  ...["", "- [x] done", "- [ ] open", "1. one", "", "> quote", ""],
  ...["> [!note] T", "> x", "", "> [!tip] T", "> x", "", "> [!bug] T"],
  ...[
    "> > [!faq]",
    "> > [x](y) `z` <i>",
    "",
    "> [!faq] T",
    "> x",
    "",
    "> [!cite] T",
    "> x",
    "",
  ],
  ...["```py", "if True: # b", '  "c"', "```", "", "| a |", "|--|", "| 1 |"],
  ...["", "<b>", "", "[^1]: note"],
);

test.for(["light", "dark"])("is easy to read in %s", async (scheme) => {
  showIn(scheme);
  await openPage(EVERYTHING);
  const weak = textsInSight().filter(({ contrast }) => contrast < 4.5);
  expect(weak).toEqual([]);
  const icons = [...shown().querySelectorAll(".callout-title svg")];
  expect(icons).toHaveLength(6);
  for (const icon of icons) {
    const ground = getComputedStyle(icon.closest(".callout") as Element);
    const { color } = getComputedStyle(icon);
    expect(contrastOn([ground], color), color).toBeGreaterThan(3);
  }
});

test("shows its focus quietly, to who uses the keyboard", async () => {
  await openPage("words");
  shown().focus();
  const line = () => getComputedStyle(shown(), "::before").borderTopWidth;
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}{Tab}");
  await expect.element(shownPage).toHaveFocus();
  expect(line()).toBe("2px");
  expect(getComputedStyle(shown()).outlineStyle).toBe("none");
  await forceColors();
  expect(line()).toBe("2px");
  await shownPage.click();
  expect(line()).toBe("0px");
});

test("scrolls by the keyboard, and comes back to where it was", async () => {
  await openPage("words\n\n".repeat(200), { "a.py": "one = 1" });
  shown().focus();
  const scrolled = new Promise((resolve) => {
    shown().addEventListener("scrollend", resolve, { once: true });
  });
  await userEvent.keyboard("{PageDown}");
  await scrolled;
  const left = shown().scrollTop;
  expect(left).toBeGreaterThan(300);
  await row("a.py").click();
  await expect.element(textbox).toBeVisible();
  await button("Back").click();
  await expect.element(shownPage).toBeVisible();
  await expect.poll(() => shown().scrollTop).toBe(left);
});

test("shows a changed file anew, without a jump", async () => {
  const text = "words\n\n".repeat(200);
  const disk = { "README.md": `old ${text}` };
  const host = await showFiles(disk);
  await row("README.md").dblClick();
  await expect.element(page.getByText("old words")).toBeVisible();
  shown().scrollTop = 500;
  const kept = shown();
  disk["README.md"] = `new ${text}`;
  tellChanged(host, "README.md");
  await vi.waitFor(() => expect(shown().textContent).toContain("new words"));
  expect(shown()).toBe(kept);
  expect(shown().scrollTop).toBe(500);
});

/** How far below the top of the view the part with this text starts. */
const depthOf = (text: string) =>
  page.getByText(text, { exact: true }).element().getBoundingClientRect().top -
  shown().getBoundingClientRect().top;

test.for([
  ["above", (text: string) => `new\n\n# Title\n\n${text}`],
  ["below", (text: string) => `${text}\n\nnew`],
  [
    "at the start, in Windows line ends",
    (text: string) => `new\r\n\r\n${text}`,
  ],
] as const)("a change %s leaves the text in sight where it is", async (to) => {
  const [, change] = to;
  const text = Array.from({ length: 200 }, (_, at) => `word ${at}`);
  const disk = { "README.md": text.join("\n\n") };
  const host = await showFiles(disk);
  await row("README.md").dblClick();
  await expect.element(shownPage).toHaveAttribute("aria-busy", "false");
  shown().scrollTop = 1500;
  await new Promise(requestAnimationFrame);
  const [first = 0] = [...text.keys()].filter(
    (at) => depthOf(`word ${at}`) >= -20,
  );
  const before = depthOf(`word ${first}`);
  disk["README.md"] = change(disk["README.md"]);
  tellChanged(host, "README.md");
  await vi.waitFor(() => expect(shown().textContent).toContain("new"));
  await new Promise(requestAnimationFrame);
  expect(Math.abs(depthOf(`word ${first}`) - before)).toBeLessThan(2);
});

test("takes the focus from the source that it comes in place of", async () => {
  await openPage("# One", { "a.py": "word" });
  await row("a.py").dblClick();
  await expect.element(textbox).toBeVisible();
  (textbox.element() as HTMLElement).focus();
  await userEvent.keyboard(BACK);
  await expect.element(shownPage).toHaveFocus();
});

test.for([
  [2, 1],
  [0, 0],
])("a jump to line %i, column %i shows the source there", async (to) => {
  const [line = 0, column = 0] = to;
  const place = { repository: shared.id, path: "README.md", line, column };
  const host = await showFiles(
    { "README.md": "# One\n\nword\n", "a.py": "word" },
    {
      "navigation.declaration": () => ({
        ok: true,
        value: [{ place, installedCopy: null, problem: null }],
      }),
    },
  );
  host.tell("servers.changed", [
    {
      repository: shared.id,
      language: "python",
      state: "ready",
      problem: null,
    },
  ]);
  await row("README.md").dblClick();
  await expect
    .element(page.getByRole("heading", { name: "One" }))
    .toBeVisible();
  await row("a.py").dblClick();
  await expect.element(textbox).toHaveTextContent("word");
  (textbox.element() as HTMLElement).focus();
  await userEvent.keyboard("{F12}");
  await expect.poll(() => textbox.element().textContent).toContain("# One");
  await expect.element(textbox).toHaveFocus();
  await button("Back").click();
  await button("Back").click();
  await expect.element(shownPage).toBeVisible();
});

test.for([0, 2])(
  "a jump to line %i of the shown page goes to the source, and back to the page",
  async (line) => {
    const place = { repository: shared.id, path: "README.md" };
    const host = await showFiles(
      { "README.md": `# One\n\n${"word\n\n".repeat(200)}`, "a.py": "word" },
      {
        "usages.find": () => ({
          ok: true,
          value: { searching: [shared.id], problems: [], omitsUses: false },
        }),
      },
    );
    await row("a.py").dblClick();
    await expect.element(textbox).toHaveTextContent("word");
    (textbox.element() as HTMLElement).focus();
    await userEvent.keyboard("{Shift>}{F12}{/Shift}");
    const isSearch = ([name]: [string, ...unknown[]]) => name === "usages.find";
    await expect.poll(() => host.asked.filter(isSearch)).toHaveLength(1);
    const [, asked] = host.asked.find(isSearch) as [
      string,
      Params<"usages.find">,
    ];
    host.tell("usages.found", {
      search: asked.search,
      usages: [
        {
          place: { ...place, line, column: 0 },
          line: "word",
          name: { from: 0, to: 4 },
          match: "exact",
        },
      ],
    });
    await row("README.md").dblClick();
    await expect.element(shownPage).toHaveAttribute("aria-busy", "false");
    shown().scrollTop = 300;
    await page.getByRole("option").click();
    await expect.element(textbox).toBeVisible();
    await expect.element(shownPage).not.toBeInTheDocument();
    await button("Back").click();
    await expect.element(shownPage).toBeVisible();
    expect(shown().scrollTop).toBe(300);
  },
);

test("a place saved in the source is restored there, and saved unchanged", async () => {
  const text = "words\n\n".repeat(200);
  const saved: ViewState[] = [];
  const at = (path: string, line: number, scrollTop: number, column = 0) => ({
    ...savedTab(shared.id, path),
    line,
    column,
    scrollTop,
  });
  await showFiles(
    { "a.md": text, "b.md": text, "c.md": text, "d.md": text, "e.md": text },
    {
      "view.read": () => ({
        ok: true,
        value: stateOf([
          at("a.md", 40, 700),
          at("b.md", 0, 700),
          at("c.md", 0, 0),
          at("d.md", 2, 0),
          at("e.md", 0, 0, 3),
        ]),
      }),
      "view.save": ({ state }) => {
        saved.push(state);
        return { ok: true, value: undefined };
      },
    },
  );
  await expect.element(textbox).toBeVisible();
  for (const name of ["b.md", "d.md", "e.md"]) {
    await tab(name).click();
    await expect
      .element(page.getByRole("textbox", { name: `Source of ${name}` }))
      .toBeVisible();
  }
  await tab("c.md").click();
  await expect.element(shownPage).toBeVisible();
  await expect
    .poll(() => shown().scrollHeight)
    .toBeGreaterThan(shown().clientHeight);
  shown().scrollTop = 400;
  await expect.poll(() => saved.at(-1)?.tabs[2]?.topLine).toBeGreaterThan(0);
  expect(
    saved
      .at(-1)
      ?.tabs.map(({ line, scrollTop, view }) => [line, scrollTop, view]),
  ).toEqual([
    [40, 700, "source"],
    [0, 700, "source"],
    [0, undefined, "page"],
    [2, 0, "source"],
    [0, 0, "source"],
  ]);
});

test.for([
  ["below", true],
  ["above", false],
] as const)(
  "opens a file %s the size limit: page %s",
  async ([, highlight]) => {
    const content = { kind: "text", text: "# Read", highlight } as const;
    await showFiles({ "README.md": content });
    await row("README.md").dblClick();
    if (highlight) {
      await expect.element(page.getByRole("heading")).toBeVisible();
      return;
    }
    await expect.element(textbox).toHaveTextContent("# Read");
    await expect.element(page.getByText(/files of up to 2 MB/)).toBeVisible();
  },
);

test("shows the source of a file that can't be read as a page", async () => {
  const text = `${">".repeat(10_000)} deep`;
  await showFiles({ "README.md": text });
  await row("README.md").dblClick();
  await expect
    .element(page.getByText(/couldn't be read as a page/))
    .toBeVisible();
  await expect.element(textbox).toBeVisible();
  await expect.element(shownTab).toHaveAccessibleName(/README\.md/);
  await expect.element(panel).toBeVisible();
});

/** Stands in for the workers that read pages. The test says when each answers. */
function standInWorkers() {
  const made: StandIn[] = [];
  class StandIn {
    onmessage: (event: { data: unknown }) => void = () => {};
    onerror: () => void = () => {};
    text = "";
    isEnded = false;
    constructor() {
      made.push(this);
    }
    postMessage(text: string) {
      this.text = text;
    }
    terminate() {
      this.isEnded = true;
    }
    answer() {
      this.onmessage({ data: pageOf(this.text) });
    }
  }
  vi.stubGlobal("Worker", StandIn);
  onTestFinished(() => void vi.unstubAllGlobals());
  return made;
}

test("shows the source at once when the reading fails", async () => {
  const workers = standInWorkers();
  await showFiles({ "README.md": "text" });
  await row("README.md").dblClick();
  await expect.element(shownPage).toHaveAttribute("aria-busy", "true");
  workers[0]?.onerror();
  expect(workers[0]?.isEnded).toBe(true);
  await expect.element(textbox).toHaveTextContent("text");
});

test("ends the reading of a file whose tab closes", async () => {
  const workers = standInWorkers();
  await showFiles({ "README.md": "text" });
  await row("README.md").dblClick();
  await expect.element(shownPage).toHaveAttribute("aria-busy", "true");
  expect(workers.map(({ isEnded }) => isEnded)).toEqual([false]);
  await button("Close README.md").click();
  await expect.element(shownPage).not.toBeInTheDocument();
  expect(workers.map(({ isEnded }) => isEnded)).toEqual([true]);
});

test("a page is no stop for the Tab key until it is read", async () => {
  const workers = standInWorkers();
  await showFiles({ "README.md": "# One" });
  await row("README.md").dblClick();
  await expect.element(shownPage).toHaveAttribute("tabindex", "-1");
  workers[0]?.answer();
  await expect.element(shownPage).toHaveAttribute("tabindex", "0");
});

test("reads a file once, however often it shows", async () => {
  const workers = standInWorkers();
  await showFiles({ "README.md": "# One", "a.py": "word" });
  await row("README.md").dblClick();
  await expect.element(shownPage).toHaveAttribute("aria-busy", "true");
  workers[0]?.answer();
  await expect.element(page.getByRole("heading")).toBeVisible();
  await row("a.py").dblClick();
  await expect.element(textbox).toBeVisible();
  await tab("README.md").click();
  await expect.element(page.getByRole("heading")).toBeVisible();
  expect(workers).toHaveLength(1);
});

test("a file that keeps changing shows what was read, then its newest text", async () => {
  const workers = standInWorkers();
  const disk = { "log.md": "# 0" };
  const host = await showFiles(disk);
  await row("log.md").dblClick();
  await expect.element(shownPage).toHaveAttribute("aria-busy", "true");
  const reads = () =>
    host.asked.filter(([name]) => name === "files.read").length;
  const change = async (text: string) => {
    const before = reads();
    disk["log.md"] = text;
    tellChanged(host, "log.md");
    await expect.poll(reads).toBeGreaterThan(before);
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
  };
  await change("# 1");
  await change("# 2");
  expect(workers.map(({ text }) => text)).toEqual(["# 0"]);
  expect(workers[0]?.isEnded).toBe(false);
  workers[0]?.answer();
  await expect.element(page.getByRole("heading")).toHaveTextContent("0");
  await expect
    .poll(() => workers.map(({ text }) => text))
    .toEqual(["# 0", "# 2"]);
  // Two failures one after the other, with another change between them.
  await change("# 3");
  workers[1]?.onerror();
  await expect.element(textbox).toHaveTextContent("# 3");
  await expect.poll(() => workers.at(-1)?.text).toBe("# 3");
  await change("# 4");
  workers[2]?.onerror();
  await expect.poll(() => workers.at(-1)?.text).toBe("# 4");
  workers[3]?.answer();
  await expect.element(page.getByRole("heading")).toHaveTextContent("4");
  expect(workers).toHaveLength(4);
});

test("takes no focus once it is read, unless a jump went to it", async () => {
  const workers = standInWorkers();
  await showFiles({ "a.py": "word", "b.py": "word", "README.md": "# One" });
  await row("a.py").dblClick();
  await row("b.py").dblClick();
  await button("Back").click();
  await row("README.md").dblClick();
  await expect.element(shownPage).toHaveAttribute("aria-busy", "true");
  (document.activeElement as HTMLElement).blur();
  workers[0]?.answer();
  await expect.element(page.getByRole("heading")).toBeVisible();
  expect(document.activeElement).toBe(document.body);
});

test("the page takes the focus of the source that stood in for it", async () => {
  const workers = standInWorkers();
  const disk = { "README.md": "# One" };
  const host = await showFiles(disk);
  await row("README.md").dblClick();
  await expect.element(shownPage).toHaveAttribute("aria-busy", "true");
  workers[0]?.onerror();
  await textbox.click();
  await expect.element(textbox).toHaveFocus();
  disk["README.md"] = "# Two";
  tellChanged(host, "README.md");
  await expect.poll(() => workers.length).toBe(2);
  workers[1]?.answer();
  await expect.element(page.getByRole("heading")).toHaveTextContent("Two");
  await expect.element(shownPage).toHaveFocus();
});

test("gives up a file that takes too long to read", async () => {
  const ended = vi.fn();
  let startedAt = 0;
  class Silent {
    postMessage() {
      startedAt = Date.now();
    }
    terminate = ended;
  }
  vi.stubGlobal("Worker", Silent);
  onTestFinished(() => void vi.unstubAllGlobals());
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  onTestFinished(() => void vi.useRealTimers());
  await showFiles({ "README.md": "slow" });
  await row("README.md").dblClick();
  await expect.element(shownPage).toHaveAttribute("aria-busy", "true");
  shown().focus();
  // A wait for an element moves this time too.
  const passed = Date.now() - startedAt;
  await vi.advanceTimersByTimeAsync(9_999 - passed);
  expect(ended).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await expect.element(textbox).toHaveTextContent("slow");
  await expect.element(textbox).toHaveFocus();
  expect(ended).toHaveBeenCalledOnce();
});
