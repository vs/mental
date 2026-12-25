/** Where a key leads in a list, or `undefined` for a key that doesn't move. */
export function afterKey(
  count: number,
  from: number,
  key: string,
  page: number,
): number | undefined {
  const steps: Record<string, number> = {
    ArrowDown: 1,
    ArrowUp: -1,
    PageDown: page,
    PageUp: -page,
    Home: -Infinity,
    End: Infinity,
  };
  const step = steps[key];
  if (step === undefined) return undefined;
  return Math.max(Math.min(from + step, count - 1), 0);
}
