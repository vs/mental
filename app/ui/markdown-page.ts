import { useEffect, useState } from "react";
import type { MarkdownPage } from "./state/markdown.ts";

/** The parser takes minutes for some small texts. */
const READ_LIMIT_MS = 10_000;

type Reading = MarkdownPage | "failed";

/** What was read, for when a file shows again. */
const readings = new WeakMap<object, Reading>();

/**
 * The page of a Markdown text, and the text it is of. There is none until it is
 * read. While a changed text is read, the page before it stays. A text that
 * changes during a reading waits for its end, or a file that keeps changing
 * would never show.
 */
export function useMarkdownPage(content: { text: string }) {
  const [asked, setAsked] = useState(content);
  const [latest, setLatest] = useState({
    content,
    reading: readings.get(content),
  });
  if (asked !== content && readings.has(asked)) setAsked(content);
  useEffect(() => {
    if (readings.has(asked)) return;
    return readPage(asked.text, (reading) => {
      readings.set(asked, reading);
      setLatest({ content: asked, reading });
    });
  }, [asked]);
  return latest;
}

/** Reads beside the window, which answers meanwhile. Returns what ends it. */
function readPage(text: string, tell: (reading: Reading) => void): () => void {
  const worker = new Worker(new URL("./markdown-worker.ts", import.meta.url), {
    type: "module",
  });
  const limit = setTimeout(() => finish("failed"), READ_LIMIT_MS);
  function end(): void {
    clearTimeout(limit);
    worker.terminate();
  }
  function finish(reading: Reading): void {
    end();
    tell(reading);
  }
  worker.onmessage = ({ data }: MessageEvent<MarkdownPage>) => finish(data);
  worker.onerror = () => finish("failed");
  worker.postMessage(text);
  return end;
}
