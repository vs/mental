import { createRoot } from "react-dom/client";
import { coreClient } from "../core/client.js";
import { serverSource } from "../core/source.js";
import { browserElk, elkLayout, keptLayout } from "../stage/layout.js";
import { App } from "./App.js";

/** How long one container's layout may take. */
const LAYOUT_MS = 10_000;

/**
 * Starts the viewer in `root`: the project of the server that sent the
 * page, the core in a worker, and ELK in a worker of its own, its layouts
 * kept in the page's local storage.
 */
export function start(root: HTMLElement | null): void {
  if (root === null) {
    throw new Error(
      "the page has no element with the id `root` to show the viewer in; rebuild it with `mise run viewer`",
    );
  }
  const worker = new Worker(new URL("../core/worker.ts", import.meta.url), {
    type: "module",
  });
  createRoot(root).render(
    <App
      source={serverSource("")}
      build={coreClient(worker)}
      layout={keptLayout(elkLayout(LAYOUT_MS, browserElk), localStorage)}
    />,
  );
}
