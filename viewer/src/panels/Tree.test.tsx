// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { snapshotOf } from "../../tests/reference.js";
import { index } from "../state/store.js";
import { initialView, toggle, type ViewState } from "../state/view.js";
import { Tree } from "./Tree.js";

afterEach(cleanup);

const store = index(snapshotOf("report-jobs"));
const UNIT = "reports/unit:reports";
const TASKS = `${UNIT}#file:src/app/tasks.py`;

function shown(view: ViewState) {
  const onFocus = vi.fn();
  const onToggle = vi.fn();
  const result = render(
    <Tree store={store} view={view} onFocus={onFocus} onToggle={onToggle} />,
  );
  return { ...result, onFocus, onToggle };
}

const item = (name: string) =>
  screen.getByRole("treeitem", {
    name: new RegExp(`^${name.replace(/[.()]/g, "\\$&")}`),
  });

test("f11_tree_lists_children_and_toggles", () => {
  const { onFocus, rerender, onToggle } = shown(initialView(store));
  const rows = screen.getAllByRole("treeitem");
  expect(rows).toHaveLength(1 + 51);
  expect(item("reports").getAttribute("aria-expanded")).toBe("true");
  expect(item("src/app/tasks.py").getAttribute("aria-expanded")).toBe("false");
  expect(item("amqp 5.4.2").hasAttribute("aria-expanded")).toBe(false);
  expect(item("src/app/tasks.py").textContent).toContain("5");
  expect(item("pyproject.toml").className).toContain("derived");
  expect(item("amqp 5.4.2").className).not.toContain("derived");
  fireEvent.click(item("amqp 5.4.2"));
  expect(onFocus).toHaveBeenCalledWith(`${UNIT}/pin:amqp`);
  rerender(
    <Tree
      store={store}
      view={toggle(initialView(store), TASKS)}
      onFocus={onFocus}
      onToggle={onToggle}
    />,
  );
  expect(screen.getAllByRole("treeitem").length).toBeGreaterThan(52);
  expect(item("src/app/tasks.py").getAttribute("aria-expanded")).toBe("true");
  expect(item("callee s3 = boto3").getAttribute("aria-level")).toBe("3");
});

test("f15_tree_is_a_keyboard_tree", () => {
  const view = toggle(initialView(store), TASKS);
  const { onFocus, onToggle } = shown({ ...view, focus: UNIT });
  expect(screen.getByRole("tree").getAttribute("aria-label")).toBe("Model");
  const unit = item("reports");
  expect(unit.getAttribute("aria-selected")).toBe("true");
  expect(unit.tabIndex).toBe(0);
  expect(item("pyproject.toml").tabIndex).toBe(-1);
  fireEvent.keyDown(unit, { key: "ArrowDown" });
  expect(document.activeElement).toBe(item("pyproject.toml"));
  fireEvent.keyDown(item("pyproject.toml"), { key: "ArrowUp" });
  expect(document.activeElement).toBe(unit);
  fireEvent.keyDown(unit, { key: "ArrowUp" });
  expect(document.activeElement).toBe(unit);
  fireEvent.keyDown(item("src/app/api.py"), { key: "ArrowRight" });
  expect(onToggle).toHaveBeenLastCalledWith(`${UNIT}#file:src/app/api.py`);
  fireEvent.keyDown(item("src/app/tasks.py"), { key: "ArrowRight" });
  expect(document.activeElement).toBe(item("callee s3 = boto3"));
  fireEvent.keyDown(item("amqp 5.4.2"), { key: "ArrowRight" });
  expect(onToggle).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(item("src/app/tasks.py"), { key: "ArrowLeft" });
  expect(onToggle).toHaveBeenLastCalledWith(TASKS);
  fireEvent.keyDown(item("callee s3 = boto3"), { key: "ArrowLeft" });
  expect(document.activeElement).toBe(item("src/app/tasks.py"));
  fireEvent.keyDown(item("pyproject.toml"), { key: "Enter" });
  expect(onFocus).toHaveBeenLastCalledWith(`${UNIT}#file:pyproject.toml`);
  fireEvent.keyDown(item("uv.lock"), { key: " " });
  expect(onFocus).toHaveBeenLastCalledWith(`${UNIT}#file:uv.lock`);
  const last = screen.getAllByRole("treeitem").at(-1);
  if (last === undefined) throw new Error("no rows");
  last.focus();
  fireEvent.keyDown(last, { key: "ArrowDown" });
  expect(document.activeElement).toBe(last);
  expect(fireEvent.keyDown(unit, { key: "x" })).toBe(true);
  expect(fireEvent.keyDown(unit, { key: "Enter" })).toBe(false);
});

test("a focus the tree does not show leaves the first row reachable", () => {
  shown({
    ...initialView(store),
    focus: `${UNIT}/site:app-api-callee-fastapi`,
  });
  expect(item("reports").tabIndex).toBe(0);
});
