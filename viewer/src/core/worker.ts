import { type Ask, answer } from "./core.js";
import init from "./pkg/mentaldbg.js";

// A browser does not pass a worker's unhandled rejection to the page, so a
// core that does not start answers each ask with the reason instead.
const failed = init().then(
  () => null,
  (error: unknown) =>
    `the viewer's core did not start (${String(error)}); rebuild the viewer with \`mise run viewer\` and reload the page`,
);

addEventListener("message", async (event: MessageEvent<Ask>) => {
  const reason = await failed;
  postMessage(
    reason === null ? answer(event.data) : { id: event.data.id, error: reason },
  );
});
