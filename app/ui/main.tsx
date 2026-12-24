import { createRoot } from "react-dom/client";
import type { Host } from "../host/contract.ts";
import { App } from "./app.tsx";

declare global {
  interface Window {
    /** Set before the page loads: by the preload script, or by a test. */
    host: Host;
  }
}

const container = document.createElement("div");
document.body.append(container);
createRoot(container).render(<App host={window.host} />);
