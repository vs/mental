import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { onTestFinished } from "vitest";

/**
 * Renders into the test's page until the test ends, and can render anew. What
 * is shown hears the keys by the time this returns.
 */
export function show(element: ReactNode): (element: ReactNode) => void {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = (next: ReactNode) => flushSync(() => root.render(next));
  render(element);
  onTestFinished(() => {
    root.unmount();
    container.remove();
  });
  return render;
}
