// @vitest-environment jsdom
import type { ElkNode } from "elkjs/lib/elk-api.js";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { snapshotOf } from "../../tests/reference.js";
import type { Snapshot } from "../contract/snapshot.js";
import type { ProjectSource } from "../core/source.js";
import type { Mounted } from "../render/mount.js";
import type { Layout, Point } from "../stage/scene.js";
import { App } from "./App.js";

const canvas = vi.hoisted(() => ({ pick: (_point: Point) => {}, drawn: 0 }));
vi.mock("../render/mount.js", () => ({
  mount: async (): Promise<Mounted> => ({
    draw: () => (canvas.drawn += 1),
    onPick: (pick) => (canvas.pick = pick),
    bringIntoView: () => {},
    destroy: () => {},
  }),
}));

beforeEach(() => {
  Element.prototype.scrollIntoView = () => {};
  globalThis.history.replaceState(null, "", "/");
});
afterEach(cleanup);

const UNIT = "reports/unit:reports";
const TASKS = `${UNIT}#file:src/app/tasks.py`;
const COMMIT = `${UNIT}/site:app-tasks-generate-report-callee-s-commit-0`;

/** Places a container's children in a row: enough to draw and pick. */
const layout: Layout = async (graph: ElkNode) => {
  const children = (graph.children ?? []).map((child, at) => ({
    ...child,
    x: at * 400,
    y: 0,
  }));
  const edges = (graph.edges ?? []).map((edge) => ({
    ...edge,
    sections: [
      {
        id: `${edge.id}s`,
        startPoint: { x: 0, y: 0 },
        endPoint: { x: 1, y: 0 },
      },
    ],
  }));
  return {
    ...graph,
    children,
    edges,
    width: children.length * 400 + 400,
    height: 400,
  };
};

const source: ProjectSource = {
  load: async () => ({ files: [], dir: "/home/me/report-jobs", revision: "r" }),
  revision: async () => "r",
};
const build = async (): Promise<Snapshot> => snapshotOf("report-jobs");

async function shown() {
  render(<App source={source} build={build} layout={layout} />);
  expect(screen.getByText(/Loading the model/)).toBeTruthy();
  await act(async () => {});
  await act(async () => {});
}

test("the app marks when the stage has placed the whole scene", async () => {
  performance.clearMarks("scene-placed");
  await shown();
  expect(performance.getEntriesByName("scene-placed")).toHaveLength(1);
});

test("the app opens on the system, with its tree, picture and details", async () => {
  await shown();
  expect(screen.getByRole("tree")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "reports" })).toBeTruthy();
  expect(screen.getByText("No code stands behind this node.")).toBeTruthy();
  expect(screen.getByLabelText("Picture of the model")).toBeTruthy();
  expect(canvas.drawn).toBeGreaterThan(0);
});

test("f11: search focuses a site, the URL holds it, and opening that URL shows the same", async () => {
  await shown();
  fireEvent.change(screen.getByRole("combobox"), {
    target: { value: "commit" },
  });
  fireEvent.mouseDown(
    screen.getByRole("option", { name: /generate-report-callee-s-commit-0/ }),
  );
  await act(async () => {});
  expect(decodeURIComponent(location.hash)).toContain(`focus=${COMMIT}`);
  expect(
    screen.getByRole("heading", { name: "callee s.commit()" }),
  ).toBeTruthy();
  expect(
    screen.getByRole("treeitem", {
      name: /^callee s\.commit\(\)/,
      selected: true,
    }),
  ).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "src/app/tasks.py:32" }),
  ).toBeTruthy();
  const url = location.hash;
  cleanup();
  globalThis.history.replaceState(null, "", url);
  await shown();
  expect(
    screen.getByRole("heading", { name: "callee s.commit()" }),
  ).toBeTruthy();
});

test("f11: a focus is a history step and opening a box is not; back walks the focus", async () => {
  await shown();
  const before = history.length;
  fireEvent.click(
    screen.getByRole("treeitem", { name: /^src\/app\/tasks\.py/ }),
  );
  await act(async () => {});
  expect(history.length).toBe(before + 1);
  fireEvent.keyDown(
    screen.getByRole("treeitem", { name: /^src\/app\/tasks\.py/ }),
    { key: "ArrowRight" },
  );
  await act(async () => {});
  expect(history.length).toBe(before + 1);
  expect(decodeURIComponent(location.hash)).toContain(`open=${TASKS}`);
  fireEvent.click(
    screen.getByRole("treeitem", { name: /^src\/app\/tasks\.py/ }),
  );
  await act(async () => {});
  expect(history.length).toBe(before + 1);
  globalThis.history.replaceState(
    null,
    "",
    `#focus=${encodeURIComponent(`${UNIT}/pin:amqp`)}`,
  );
  await act(async () => {
    globalThis.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  expect(screen.getByRole("heading", { name: "amqp 5.4.2" })).toBeTruthy();
});

test("f12: tracing from the details marks the trace in the URL", async () => {
  await shown();
  fireEvent.click(screen.getByRole("treeitem", { name: /^sqlalchemy/ }));
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "What leads here" }));
  await act(async () => {});
  expect(location.hash).toContain("trace=up");
  expect(
    screen
      .getByRole("button", { name: "What leads here" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
});

test("a click on the picture focuses a box, and a second click opens it", async () => {
  await shown();
  await act(async () => canvas.pick({ x: 30, y: 40 }));
  expect(screen.getByRole("heading", { name: "reports" }).textContent).toBe(
    "reports",
  );
  expect(decodeURIComponent(location.hash)).toContain(`focus=${UNIT}`);
  await act(async () => canvas.pick({ x: 30, y: 40 }));
  expect(decodeURIComponent(location.hash)).not.toContain(`open=${UNIT}`);
  await act(async () => canvas.pick({ x: -50, y: -50 }));
});

test("f13: a line of code focuses its record, and the breadcrumb an ancestor", async () => {
  await shown();
  fireEvent.change(screen.getByRole("combobox"), {
    target: { value: "commit" },
  });
  fireEvent.mouseDown(
    screen.getByRole("option", { name: /generate-report-callee-s-commit-0/ }),
  );
  await act(async () => {});
  document
    .querySelector('[data-line="52"] button')
    ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  await act(async () => {});
  expect(decodeURIComponent(location.hash)).toContain("commit-1");
  fireEvent.click(screen.getByRole("button", { name: "src/app/tasks.py" }));
  await act(async () => {});
  expect(
    screen.getByRole("heading", { name: "src/app/tasks.py" }),
  ).toBeTruthy();
});

test("a scene laid out for a view already left is not shown", async () => {
  const held: (() => void)[] = [];
  const slow: Layout = (graph) =>
    new Promise((resolve) => {
      held.push(() => resolve(layout(graph)));
    });
  render(<App source={source} build={build} layout={slow} />);
  await act(async () => {});
  await act(async () => {});
  fireEvent.click(screen.getByRole("treeitem", { name: /^uv\.lock/ }));
  await act(async () => {});
  const drawnBefore = canvas.drawn;
  await act(async () => {
    for (const release of held.splice(0)) release();
  });
  await act(async () => {
    for (const release of held.splice(0)) release();
  });
  expect(canvas.drawn).toBeGreaterThan(drawnBefore);
  expect(screen.getByRole("heading", { name: "uv.lock" })).toBeTruthy();
});

test("f6: a folder dropped on the page is shown instead", async () => {
  await shown();
  const files: Record<string, string> = {
    ".mental/model/format.json": '{"version":3}\n',
  };
  const entry = {
    isDirectory: true,
    getFile: (
      path: string,
      _o: object,
      found: (e: unknown) => void,
      missing: () => void,
    ) =>
      path in files
        ? found({
            isFile: true,
            file: (done: (f: unknown) => void) =>
              done({ text: async () => files[path] }),
          })
        : missing(),
    getDirectory: (_p: string, _o: object, found: (e: unknown) => void) =>
      found({
        isDirectory: true,
        createReader: () => ({
          readEntries: (done: (e: unknown[]) => void) =>
            done([{ name: "format.json", isFile: true }]),
        }),
      }),
  };
  const drop = new Event("drop", { bubbles: true, cancelable: true });
  Object.assign(drop, {
    dataTransfer: {
      items: [
        { webkitGetAsEntry: () => null },
        { webkitGetAsEntry: () => entry },
      ],
    },
  });
  await act(async () => {
    document.dispatchEvent(drop);
  });
  expect(drop.defaultPrevented).toBe(true);
  const over = new Event("dragover", { cancelable: true });
  document.dispatchEvent(over);
  expect(over.defaultPrevented).toBe(true);
  const empty = new Event("drop", { cancelable: true });
  Object.assign(empty, { dataTransfer: null });
  document.dispatchEvent(empty);
  await act(async () => {});
  expect(screen.getByRole("heading", { name: "reports" })).toBeTruthy();
});
