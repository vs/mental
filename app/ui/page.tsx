import type { ComponentType } from "react";
import { createRoot } from "react-dom/client";
import type { Host } from "../host/contract.ts";

declare global {
  interface Window {
    /** Set before the page loads: by the preload script, or by a test. */
    host: Host;
  }
}

export function showPage(Page: ComponentType<{ host: Host }>): void {
  const container = document.createElement("div");
  document.body.append(container);
  createRoot(container).render(<Page host={window.host} />);
}
