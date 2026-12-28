/** A height in a page, and the line of the file that is there. */
interface Edge {
  top: number;
  line: number;
}

/**
 * Where the lines of a file are in its page, as far as it is scrolled. A line is
 * counted from 0, and a part of one tells how far within it.
 */
export function pageLines(view: HTMLElement, lineCount: number) {
  /** All were measured at each scroll otherwise, and a page can have thousands. */
  const parts = view.querySelectorAll<HTMLElement>(
    "[data-line]:not(.footnotes *)",
  );
  const topOf = (inView: number) =>
    inView - view.getBoundingClientRect().top + view.scrollTop;
  const ofParts = [...parts].flatMap((part) => [
    (): Edge => ({
      top: topOf(part.getBoundingClientRect().top),
      line: Number(part.dataset.line),
    }),
    (): Edge => ({
      top: topOf(part.getBoundingClientRect().bottom),
      line: Number(part.dataset.end),
    }),
  ]);
  const edges = [
    (): Edge => ({ top: 0, line: 0 }),
    // The room above the first part belongs to it.
    ...ofParts.slice(1),
    (): Edge => ({ top: view.scrollHeight, line: lineCount }),
  ];
  return {
    lineAt: (top: number) => across(edges, "top", "line", Math.max(top, 0)),
    topAt: (line: number) => across(edges, "line", "top", line),
  };
}

/** Between the last edge that isn't beyond the value and the one after it. */
function across(
  edges: (() => Edge)[],
  from: keyof Edge,
  to: keyof Edge,
  value: number,
): number {
  let low = 0;
  let high = edges.length;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if ((edges[middle] as () => Edge)()[from] <= value) low = middle;
    else high = middle;
  }
  const before = (edges[low] as () => Edge)();
  const after = edges[high]?.() ?? before;
  const distance = after[from] - before[from];
  const passed = distance > 0 ? (value - before[from]) / distance : 0;
  return before[to] + (after[to] - before[to]) * passed;
}
