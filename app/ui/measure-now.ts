import type { EditorView } from "@codemirror/view";

/** Reading a position makes the view measure, and scroll to it, at once. */
export function measureNow(view: EditorView): void {
  view.coordsAtPos(0);
}
