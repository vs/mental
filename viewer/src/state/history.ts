import type { Key } from "./store.js";

/** The focuses before the current one, and those after it once gone back. */
export type History = { back: readonly Key[]; forward: readonly Key[] };

export const emptyHistory: History = { back: [], forward: [] };

/** Leaves `from` for another focus: it can be gone back to, and the way forward is dropped. */
export function visit(history: History, from: Key): History {
  if (history.back.at(-1) === from) return { back: history.back, forward: [] };
  return { back: [...history.back, from], forward: [] };
}

/** The focus before `current`, or `null` at the start. */
export function goBack(
  history: History,
  current: Key,
): { history: History; focus: Key } | null {
  const focus = history.back.at(-1);
  if (focus === undefined) return null;
  return {
    history: {
      back: history.back.slice(0, -1),
      forward: [current, ...history.forward],
    },
    focus,
  };
}

/** The focus after `current` once gone back, or `null` when there is none. */
export function goForward(
  history: History,
  current: Key,
): { history: History; focus: Key } | null {
  const [focus, ...forward] = history.forward;
  if (focus === undefined) return null;
  return { history: { back: [...history.back, current], forward }, focus };
}
