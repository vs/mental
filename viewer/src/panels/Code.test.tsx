// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { snapshotOf } from "../../tests/reference.js";
import type { Node, Snapshot } from "../contract/snapshot.js";
import { index } from "../state/store.js";
import { Code } from "./Code.js";

const scrolled: Element[] = [];
beforeEach(() => {
  scrolled.length = 0;
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this);
  };
});
afterEach(cleanup);

const reportJobs = index(snapshotOf("report-jobs"));
const UNIT = "reports/unit:reports";
const COMMIT = `${UNIT}/site:app-tasks-generate-report-callee-s-commit-0`;

function nodeOf(key: string): Node {
  const node = reportJobs.node(key);
  if (node === undefined) throw new Error(`no ${key}`);
  return node;
}

const lineOf = (number: number) =>
  document.querySelector(`[data-line="${number}"]`);

test("f13_code_highlights_anchored_lines", () => {
  render(
    <Code
      store={reportJobs}
      node={nodeOf(COMMIT)}
      dir={null}
      onFocus={() => {}}
    />,
  );
  expect(lineOf(32)?.className).toBe("code-line marked exact");
  expect(lineOf(31)?.className).toBe("code-line");
  expect(scrolled).toEqual([lineOf(32)]);
  expect(
    screen.getByText("the quote stands where the anchor says"),
  ).toBeTruthy();
  expect(screen.queryByText("Stored quote")).toBeNull();
  expect(screen.queryByText(/^lines /)).toBeNull();
  expect(lineOf(26)?.querySelector(".tok-keyword")?.textContent).toBe("def");
  expect(document.querySelectorAll(".code-line")).toHaveLength(
    reportJobs.source("src/app/tasks.py")?.split("\n").length ?? 0,
  );
});

test("f13_editor_link_only_with_a_directory", () => {
  const { rerender } = render(
    <Code
      store={reportJobs}
      node={nodeOf(COMMIT)}
      dir="/home/me/report-jobs"
      onFocus={() => {}}
    />,
  );
  expect(
    screen
      .getByRole("link", { name: "src/app/tasks.py:32" })
      .getAttribute("href"),
  ).toBe("vscode://file//home/me/report-jobs/src/app/tasks.py:32");
  rerender(
    <Code
      store={reportJobs}
      node={nodeOf(COMMIT)}
      dir={null}
      onFocus={() => {}}
    />,
  );
  expect(screen.queryByRole("link")).toBeNull();
  expect(screen.getByText("src/app/tasks.py:32")).toBeTruthy();
});

test("f13_clicking_a_line_focuses_its_record", () => {
  const onFocus = vi.fn();
  render(
    <Code
      store={reportJobs}
      node={nodeOf(COMMIT)}
      dir={null}
      onFocus={onFocus}
    />,
  );
  const button = lineOf(52)?.querySelector("button");
  if (button == null) throw new Error("line 52 has no record");
  fireEvent.click(button);
  expect(onFocus).toHaveBeenCalledWith(
    `${UNIT}/site:app-tasks-generate-report-callee-s-commit-1`,
  );
  expect(lineOf(33)?.querySelector("button")).toBeNull();
});

function node(key: string, anchor: Node["anchor"]): Node {
  return {
    key,
    parent: "s",
    kind: "site",
    label: key,
    derived: false,
    fields: [],
    diagnostics: [],
    anchor: anchor ?? null,
  };
}

function storeWith(
  nodes: Node[],
  text: string | null,
): ReturnType<typeof index> {
  const snapshot: Snapshot = {
    root: "s",
    nodes: [
      {
        key: "s",
        parent: null,
        kind: "system",
        label: "s",
        derived: true,
        fields: [],
        diagnostics: [],
      },
      ...nodes,
    ],
    edges: [],
    sources: text === null ? [] : [{ path: "a.py", text }],
  };
  return index(snapshot);
}

test("f13_moved_and_broken_are_marked", () => {
  const text = "one\ntwo\nthree\nfour\n";
  const moved = node("s/m", {
    path: "a.py",
    lines: [1, 1],
    quote: "three",
    status: { state: "moved", lines: [3, 3] },
  });
  const broken = node("s/b", {
    path: "a.py",
    lines: [2, 2],
    quote: "gone",
    status: { state: "broken" },
  });
  const store = storeWith([moved, broken], text);
  const { rerender } = render(
    <Code store={store} node={moved} dir={null} onFocus={() => {}} />,
  );
  expect(lineOf(3)?.className).toBe("code-line marked moved");
  expect(screen.getByText("the quote has moved").className).toBe(
    "code-status moved",
  );
  expect(screen.getByText("Stored quote").parentElement?.className).toBe(
    "code-quote moved",
  );
  expect(screen.getByText("src/a.py:1".replace("src/", ""))).toBeTruthy();
  rerender(<Code store={store} node={broken} dir={null} onFocus={() => {}} />);
  expect(document.querySelectorAll(".marked")).toHaveLength(0);
  expect(screen.getByText("the quote is no longer in the file").className).toBe(
    "code-status broken",
  );
  expect(screen.getByText("gone").tagName).toBe("PRE");
});

test("f13_large_file_is_windowed", () => {
  const text = Array.from({ length: 5000 }, (_, at) => `line ${at + 1}`).join(
    "\n",
  );
  const middle = node("s/m", {
    path: "a.py",
    lines: [2500, 2500],
    quote: "line 2500",
    status: { state: "exact" },
  });
  const start = node("s/s", {
    path: "a.py",
    lines: [3, 3],
    quote: "line 3",
    status: { state: "exact" },
  });
  const end = node("s/e", {
    path: "a.py",
    lines: [4999, 4999],
    quote: "line 4999",
    status: { state: "exact" },
  });
  const store = storeWith([middle, start, end], text);
  const { rerender } = render(
    <Code store={store} node={middle} dir={null} onFocus={() => {}} />,
  );
  expect(screen.getByText("lines 2301 to 2700 of 5000")).toBeTruthy();
  expect(document.querySelectorAll(".code-line")).toHaveLength(400);
  rerender(<Code store={store} node={start} dir={null} onFocus={() => {}} />);
  expect(screen.getByText("lines 1 to 400 of 5000")).toBeTruthy();
  rerender(<Code store={store} node={end} dir={null} onFocus={() => {}} />);
  expect(screen.getByText("lines 4601 to 5000 of 5000")).toBeTruthy();
});

test("a multi-line token is highlighted on each of its lines", () => {
  const text = 'x = """one\ntwo"""\n';
  const doc = node("s/d", {
    path: "a.py",
    lines: [1, 2],
    quote: 'x = """one\ntwo"""',
    status: { state: "exact" },
  });
  render(
    <Code
      store={storeWith([doc], text)}
      node={doc}
      dir={null}
      onFocus={() => {}}
    />,
  );
  expect(lineOf(1)?.querySelector(".tok-string")?.textContent).toBe('"""one');
  expect(lineOf(2)?.querySelector(".tok-string")?.textContent).toBe('two"""');
});

test("the narrowest anchor owns a line, and nested anchors keep theirs", () => {
  const onFocus = vi.fn();
  const wide = node("s/w", {
    path: "a.py",
    lines: [1, 3],
    quote: "one\ntwo\nthree",
    status: { state: "exact" },
  });
  const narrow = node("s/n", {
    path: "a.py",
    lines: [2, 2],
    quote: "two",
    status: { state: "exact" },
  });
  const other = node("s/o", {
    path: "b.py",
    lines: [1, 1],
    quote: "one",
    status: { state: "exact" },
  });
  const none = node("s/none", null);
  const store = storeWith([narrow, wide, other, none], "one\ntwo\nthree\n");
  render(<Code store={store} node={wide} dir={null} onFocus={onFocus} />);
  lineOf(2)?.querySelector("button")?.click();
  lineOf(1)?.querySelector("button")?.click();
  expect(onFocus.mock.calls).toEqual([["s/n"], ["s/w"]]);
});

test("a node with no anchor, or whose file is not at hand, says so", () => {
  const none = node("s/none", null);
  const { rerender } = render(
    <Code
      store={storeWith([none], null)}
      node={none}
      dir={null}
      onFocus={() => {}}
    />,
  );
  expect(screen.getByText("No code stands behind this node.")).toBeTruthy();
  const lost = node("s/l", {
    path: "a.py",
    lines: [1, 1],
    quote: "x",
    status: { state: "broken" },
  });
  rerender(
    <Code
      store={storeWith([lost], null)}
      node={lost}
      dir={null}
      onFocus={() => {}}
    />,
  );
  expect(document.querySelectorAll(".code-line")).toHaveLength(1);
});
