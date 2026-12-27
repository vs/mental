import type { EditorState, Extension } from "@codemirror/state";
import { EditorView, type Rect } from "@codemirror/view";
import type { Found, Place } from "../host/contract.ts";
import { canBeName } from "./highlight.ts";
import { isMac } from "./shortcuts.ts";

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

/** A place in the window, as an event of the pointer has it. */
export type Point = Pick<MouseEvent, "x" | "y">;

/** A name that was pressed for its menu, where, and when. */
export interface PressedName {
  time: number;
  name: Name;
  corner: Corner;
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
  /**
   * Where it is declared: for a click that follows it, or at the cursor. The
   * click has what was found already, if it was.
   */
  onJump: (name: Name | undefined, corner: Corner, found?: Found[]) => void;
  /** Where it is used, asked at the cursor. */
  onUsages: (name: Name | undefined) => void;
}

export interface MenuActions {
  onMenu: (pressed: PressedName) => void;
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

/** Command, or Control where there is none; it is held to follow a name. */
export const isFollowing = ({
  metaKey,
  ctrlKey,
}: Pick<MouseEvent, "metaKey" | "ctrlKey">) =>
  isMac() ? metaKey && !ctrlKey : ctrlKey;

/** What is known already of where a name is declared. */
type FoundOf = (view: EditorView, name: Name) => Found[] | undefined;

export const jumpOnPress = (
  actions: () => NameActions,
  foundOf: FoundOf,
): Extension => {
  const foundUnder = (event: MouseEvent, view: EditorView) => {
    const at = isFollowing(event) && nameUnder(view, event);
    return at ? foundOf(view, at.name) : undefined;
  };
  return EditorView.domEventHandlers({
    // Keeps the editor from selecting, which counts as the user's own move.
    mousedown(event, view) {
      const { metaKey, ctrlKey } = event;
      const isKept = isMac()
        ? metaKey || ctrlKey
        : foundUnder(event, view) !== undefined;
      if (isKept) view.focus();
      return isKept;
    },
    click(event, view) {
      const at = isFollowing(event) && nameUnder(view, event);
      const found = foundUnder(event, view);
      if (!at || (!found && hasDragged(view))) return;
      view.dispatch({ selection: { anchor: at.position } });
      actions().onJump(at.name, cornerOf(view, at.position), found);
    },
  });
};

/** Where the press isn't kept from the editor, a drag with it selects. */
const hasDragged = ({ state }: EditorView) =>
  !isMac() && !state.selection.main.empty;

/** On macOS, a click with Control held asks for a menu too. */
export const menuOnPress = (actions: () => MenuActions): Extension =>
  EditorView.domEventHandlers({
    contextmenu(event, view) {
      const at = nameUnder(view, event);
      if (!at || !canBeName(view.state, at.name.from)) return false;
      view.dispatch({
        selection: { anchor: at.position },
        userEvent: "select.pointer",
      });
      const corner = cornerOf(view, at.position);
      actions().onMenu({ time: event.timeStamp, name: at.name, corner });
      return true;
    },
  });

/** The name under the pointer, and the position in it that is nearest. */
export function nameUnder(view: EditorView, { x, y }: Point) {
  const at = view.posAndSideAtCoords({ x, y });
  const name = at && nameAt(view.state, at.pos, at.assoc);
  if (!name || isBeyond(view, at, x) || isBelow(view, at, y)) return undefined;
  return { name, position: at.pos };
}

/** Below the text, the end of its last line is the nearest position. */
function isBelow(view: EditorView, { pos }: At, y: number): boolean {
  return y > view.documentTop + view.lineBlockAt(pos).bottom;
}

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
