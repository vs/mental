import { EditorView } from "@codemirror/view";
import { expect } from "vitest";
import { page } from "vitest/browser";

export const LINE_HEIGHT = 20.8;
export const ABOVE_FIRST_LINE = 10;

export function lines(from: number, to: number): string[] {
  return Array.from(
    { length: to - from + 1 },
    (_, index) => `line_${from + index} = ${from + index}`,
  );
}

export const fileOf = (...parts: string[][]) => parts.flat().join("\n");

export function scroller(): HTMLElement {
  return document.querySelector(".cm-scroller") as HTMLElement;
}

export function firstVisibleLine(): string | null | undefined {
  const { top } = scroller().getBoundingClientRect();
  return [...document.querySelectorAll(".cm-line")].find(
    (line) => line.getBoundingClientRect().bottom > top + 1,
  )?.textContent;
}

/** As the app does: the editor puts the cursor back in the same step. */
export function focusSource() {
  EditorView.findFromDOM(scroller())?.focus();
}

export function cursorLine(): string | null | undefined {
  const text = getSelection()?.anchorNode?.parentElement;
  return text?.closest(".cm-line")?.textContent;
}

export async function scrollToLine(line: number) {
  scroller().scrollTop = ABOVE_FIRST_LINE + (line - 1) * LINE_HEIGHT;
  await expect.poll(firstVisibleLine).toBe(`line_${line} = ${line}`);
}

/** A click that Playwright has to try again scrolls the line elsewhere. */
export async function clickInPlace(line: string) {
  await page.getByText(line).click({ scroll: "none" });
}

/** One of the lines that `lines` makes. */
export const lineOf = (at: number) =>
  page.getByText(`line_${at} = ${at}`, { exact: true });
/** Puts the pointer on the line, in its name unless told where. */
export const rest = (at: number, x = 20) =>
  lineOf(at).hover({ position: { x, y: 10 }, scroll: "none" });
