import { EditorView } from "@codemirror/view";
import { expect } from "vitest";
import { cdp, page } from "vitest/browser";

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

/** On the screen, where the browser has the page in a frame. */
export function middleOf(shown: Element | Range) {
  const box = shown.getBoundingClientRect();
  const { left, top } = (
    window.frameElement as HTMLElement
  ).getBoundingClientRect();
  return {
    x: left + box.left + box.width / 2,
    y: top + box.top + box.height / 2,
  };
}

/** Moves and presses the browser's own mouse, so that it makes the click. */
export const mouse = (
  type: "mousePressed" | "mouseMoved" | "mouseReleased",
  at: { x: number; y: number },
  buttons = 1,
  { button = "left", modifiers = 0 } = {},
) =>
  cdp().send("Input.dispatchMouseEvent", {
    type,
    ...at,
    button: type === "mouseMoved" && buttons === 0 ? "none" : button,
    buttons,
    modifiers,
    clickCount: type === "mouseMoved" ? 0 : 1,
  } as never);

/** Of the editor, which has it also while the focus is elsewhere. */
export function selection() {
  const { state } = EditorView.findFromDOM(scroller()) as EditorView;
  const { main } = state.selection;
  const { from, to } = main;
  return {
    text: state.sliceDoc(from, to),
    endsAtStart: main.head < main.anchor,
  };
}
