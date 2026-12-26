import type { EditorState, Extension } from "@codemirror/state";
import { EditorView, type Rect } from "@codemirror/view";
import type { Place } from "../host/contract.ts";

/** A name in the text, and where it starts: lines and columns from 0. */
export interface Name extends Pick<Place, "line" | "column"> {
  text: string;
  from: number;
  to: number;
}

/** Where on the page a name was pressed, or holds the cursor. */
export interface Corner {
  left: number;
  top: number;
  bottom: number;
}

const STARTS_AS_NUMBER = /^\d/;

type At = NonNullable<ReturnType<EditorView["posAndSideAtCoords"]>>;

/** The name at a position; from -1 or 1, only one on that side of it. */
export function nameAt(
  state: EditorState,
  position: number,
  side: -1 | 0 | 1,
): Name | undefined {
  const word = state.wordAt(position);
  if (!word) return undefined;
  const { from, to } = word;
  if (position === (side < 0 ? from : to) && side !== 0) return undefined;
  const { number, from: start } = state.doc.lineAt(from);
  const text = state.sliceDoc(from, to);
  if (STARTS_AS_NUMBER.test(text)) return undefined;
  return { text, from, to, line: number - 1, column: from - start };
}

/** What a name in the text can be asked for. */
export interface NameActions {
  /** Where it is declared: for a ⌘-click on a name, or asked at the cursor. */
  onJump: (name: Name | undefined, corner: Corner) => void;
  /** Where it is used, asked at the cursor. */
  onUsages: (name: Name | undefined) => void;
}

/** Also tells when no name is at the cursor. The source takes the focus. */
export function askAtCursor(view: EditorView, actions: () => NameActions) {
  const nameAtCursor = () => {
    view.focus();
    return nameAt(view.state, view.state.selection.main.head, 0);
  };
  return {
    jump(): void {
      const name = nameAtCursor();
      const { head } = view.state.selection.main;
      actions().onJump(name, cornerOf(view, head));
    },
    findUsages: () => actions().onUsages(nameAtCursor()),
  };
}

export const jumpOnPress = (actions: () => NameActions): Extension =>
  EditorView.domEventHandlers({
    // Keeps the editor from selecting, which counts as the user's own move.
    mousedown: ({ metaKey }, view) => {
      if (metaKey) view.focus();
      return metaKey;
    },
    click: ({ metaKey, x, y }, view) => {
      const at = metaKey && view.posAndSideAtCoords({ x, y });
      const name = at && nameAt(view.state, at.pos, at.assoc);
      if (!name || isBeyond(view, at, x)) return;
      view.dispatch({ selection: { anchor: at.pos } });
      actions().onJump(name, cornerOf(view, at.pos));
    },
  });

/** Beyond the end of a line, its last position is the nearest one. */
function isBeyond(view: EditorView, { pos, assoc }: At, x: number): boolean {
  return assoc < 0 && x > drawnAt(view, pos).left;
}

/** Of the cursor or a press; out of sight, it is at the nearest edge. */
function cornerOf(view: EditorView, position: number): Corner {
  const whole = view.dom.getBoundingClientRect();
  const { left, top, bottom } = drawnAt(view, position);
  const inside = (y: number) => clamp(y, whole.top, whole.bottom);
  return {
    left: clamp(left, whole.left, whole.right),
    top: inside(top),
    bottom: inside(bottom),
  };
}

const clamp = (value: number, least: number, most: number) =>
  Math.min(Math.max(value, least), most);

/** The editor draws the cursor's line, also out of sight, and what is pressed. */
const drawnAt = (view: EditorView, position: number) =>
  view.coordsAtPos(position) as Rect;
