import { type Ask, answer } from "./core.js";
import init from "./pkg/mentaldbg.js";

const ready = init();

addEventListener("message", async (event: MessageEvent<Ask>) => {
  await ready;
  postMessage(answer(event.data));
});
