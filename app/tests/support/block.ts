/** Keeps this process from doing anything else, as a wait inside macOS does. */
export function block(ms: number): void {
  const end = performance.now() + ms;
  while (performance.now() < end);
}
