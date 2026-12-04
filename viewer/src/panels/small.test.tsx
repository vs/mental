// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { snapshotOf } from "../../tests/reference.js";
import type { Node } from "../contract/snapshot.js";
import { index } from "../state/store.js";
import { Breadcrumb } from "./Breadcrumb.js";
import { Details } from "./Details.js";
import { Notice } from "./Notice.js";

afterEach(cleanup);

const store = index(snapshotOf("report-jobs"));
const UNIT = "reports/unit:reports";
const COMMIT = `${UNIT}/site:app-tasks-generate-report-callee-s-commit-0`;

test("f11_breadcrumb_focuses_an_ancestor", () => {
  const onFocus = vi.fn();
  render(<Breadcrumb store={store} focus={COMMIT} onFocus={onFocus} />);
  const nav = screen.getByRole("navigation", { name: "Breadcrumb" });
  expect(nav.textContent).toBe(
    "reportsreportssrc/app/tasks.pycallee s.commit()",
  );
  const buttons = screen.getAllByRole("button");
  expect(buttons).toHaveLength(3);
  fireEvent.click(screen.getByRole("button", { name: "src/app/tasks.py" }));
  expect(onFocus).toHaveBeenCalledWith(`${UNIT}#file:src/app/tasks.py`);
  expect(nav.querySelector("[aria-current]")?.textContent).toBe(
    "callee s.commit()",
  );
});

test("a breadcrumb over nodes the store lacks shows what it can", () => {
  const broken = index({
    root: "s",
    nodes: [
      {
        key: "s/a",
        parent: "s/gone",
        kind: "site",
        label: "a",
        derived: false,
        fields: [],
        diagnostics: [],
      },
    ],
    edges: [],
    sources: [],
  });
  render(<Breadcrumb store={broken} focus="s/a" onFocus={() => {}} />);
  expect(screen.getAllByRole("button")).toHaveLength(1);
  render(<Breadcrumb store={broken} focus="s/missing" onFocus={() => {}} />);
  expect(screen.getAllByRole("listitem").at(-1)?.textContent).toBe("");
});

function node(extra: Partial<Node>): Node {
  return {
    key: "s/x",
    parent: "s",
    kind: "site",
    label: "callee s.commit()",
    derived: false,
    fields: [],
    diagnostics: [],
    ...extra,
  };
}

test("details_shows_fields_and_says_derived", () => {
  const onTrace = vi.fn();
  const { rerender } = render(
    <Details
      node={node({ fields: [{ name: "kind", value: "callee" }] })}
      trace={null}
      onTrace={onTrace}
    />,
  );
  expect(
    screen.getByRole("heading", { name: "callee s.commit()" }),
  ).toBeTruthy();
  expect(screen.getByText("kind").nextElementSibling?.textContent).toBe(
    "callee",
  );
  expect(screen.queryByText(/derived/)).toBeNull();
  expect(screen.queryByRole("list", { name: "Diagnostics" })).toBeNull();
  rerender(
    <Details
      node={node({
        derived: true,
        kind: "file",
        unresolved: "no_type",
        diagnostics: [
          {
            code: "syntax-error",
            severity: "warning",
            message: "a file does not parse",
            lines: [3, 3],
          },
          {
            code: "module-missing",
            severity: "error",
            message: "import app.gone names no module",
          },
        ],
      })}
      trace="up"
      onTrace={onTrace}
    />,
  );
  expect(
    screen.getByText(/derived: no record of the model stands for it/),
  ).toBeTruthy();
  expect(screen.getByText("unresolved: no_type")).toBeTruthy();
  expect(screen.queryByRole("term")).toBeNull();
  const diagnostics = screen.getByRole("list", { name: "Diagnostics" });
  expect(diagnostics.children).toHaveLength(2);
  expect(diagnostics.children[1]?.className).toBe("error");
  const up = screen.getByRole("button", { name: "What leads here" });
  const down = screen.getByRole("button", { name: "What this leads to" });
  expect([
    up.getAttribute("aria-pressed"),
    down.getAttribute("aria-pressed"),
  ]).toEqual(["true", "false"]);
  fireEvent.click(up);
  expect(onTrace).toHaveBeenLastCalledWith(null);
  fireEvent.click(down);
  expect(onTrace).toHaveBeenLastCalledWith("down");
  rerender(<Details node={node({})} trace="down" onTrace={onTrace} />);
  fireEvent.click(screen.getByRole("button", { name: "What this leads to" }));
  expect(onTrace).toHaveBeenLastCalledWith(null);
  fireEvent.click(screen.getByRole("button", { name: "What leads here" }));
  expect(onTrace).toHaveBeenLastCalledWith("up");
});

test("notice_shows_core_error_and_keeps_the_picture", () => {
  const { container, rerender } = render(
    <Notice error={null} offline={null} gone={null} />,
  );
  expect(container.textContent).toBe("");
  rerender(
    <Notice
      error="the model has no build unit; run `mentalc build`"
      offline={null}
      gone={null}
    />,
  );
  expect(screen.getByRole("alert").textContent).toBe(
    "the model has no build unit; run `mentalc build`",
  );
  rerender(<Notice error={null} offline={null} gone={COMMIT} />);
  expect(screen.getByRole("alert").textContent).toBe(
    `${COMMIT} is no longer in the model; showing what held it.`,
  );
});

test("notice_not_connected_and_retries", () => {
  render(
    <Notice error={null} offline="cannot reach mentaldbg serve" gone={null} />,
  );
  expect(screen.getByRole("alert").textContent).toBe(
    "Not connected: cannot reach mentaldbg serve. Trying again every second.",
  );
});
