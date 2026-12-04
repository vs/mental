// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { snapshotOf } from "../../tests/reference.js";
import { index } from "../state/store.js";
import { Search } from "./Search.js";

afterEach(cleanup);

const store = index(snapshotOf("report-jobs"));
const UNIT = "reports/unit:reports";

function searching() {
  const onPick = vi.fn();
  render(<Search store={store} onPick={onPick} />);
  const input = screen.getByRole("combobox", { name: "Search the model" });
  return { onPick, input };
}

test("f11_search_picks_a_result", () => {
  const { onPick, input } = searching();
  expect(screen.queryByRole("listbox")).toBeNull();
  fireEvent.change(input, { target: { value: "commit" } });
  const options = screen.getAllByRole("option");
  expect(options).toHaveLength(8);
  expect(options[0]?.getAttribute("aria-selected")).toBe("true");
  expect(input.getAttribute("aria-activedescendant")).toBe(options[0]?.id);
  fireEvent.mouseDown(
    screen.getByRole("option", {
      name: /callee s\.commit\(\).*generate-report-callee-s-commit-0/,
    }),
  );
  expect(onPick).toHaveBeenCalledWith(
    `${UNIT}/site:app-tasks-generate-report-callee-s-commit-0`,
  );
  expect((input as HTMLInputElement).value).toBe("");
});

test("the arrows choose a result and Enter picks it", () => {
  const { onPick, input } = searching();
  fireEvent.change(input, { target: { value: "commit" } });
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "ArrowUp" });
  expect(screen.getAllByRole("option")[1]?.getAttribute("aria-selected")).toBe(
    "true",
  );
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onPick).toHaveBeenCalledWith(
    `${UNIT}/site:app-api-create-report-callee-s-commit`,
  );
  fireEvent.change(input, { target: { value: "commit" } });
  for (let i = 0; i < 12; i++) fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(screen.getAllByRole("option")[7]?.getAttribute("aria-selected")).toBe(
    "true",
  );
  for (let i = 0; i < 12; i++) fireEvent.keyDown(input, { key: "ArrowUp" });
  expect(screen.getAllByRole("option")[0]?.getAttribute("aria-selected")).toBe(
    "true",
  );
});

test("Escape clears, Enter with nothing found picks nothing, other keys pass", () => {
  const { onPick, input } = searching();
  fireEvent.change(input, { target: { value: "zzz-nothing" } });
  expect(input.getAttribute("aria-activedescendant")).toBeNull();
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onPick).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "commit" } });
  fireEvent.keyDown(input, { key: "Escape" });
  expect((input as HTMLInputElement).value).toBe("");
  expect(fireEvent.keyDown(input, { key: "a" })).toBe(true);
});
