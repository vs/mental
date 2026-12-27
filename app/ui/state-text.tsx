/** The text of a mark in the window's corner, cut off where there's no room. */
export function StateText({ children }: { children: string }) {
  return (
    <span className="state-text" title={children}>
      {children}
    </span>
  );
}
