import { pageOf } from "./state/markdown.ts";

/** Answers a text with its page. The parser can take long, or fail. */
addEventListener("message", ({ data }: MessageEvent<string>) =>
  postMessage(pageOf(data)),
);
