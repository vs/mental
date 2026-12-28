import { startTransition, useEffect, useState } from "react";
import type { MarkdownPage } from "./state/markdown.ts";

/** The parser takes minutes for some small texts. */
const READ_LIMIT_MS = 10_000;

export type Reading = MarkdownPage | "failed";

/** What was read, for when a file shows again. */
const readings = new WeakMap<object, Reading>();

/**
 * The page of a Markdown text, or nothing until it is read. While a changed text
 * is read, the page before it stays.
 */
export function useMarkdownPage(content: {
  text: string;
}): Reading | undefined {
  const [latest, setLatest] = useState(() => readings.get(content));
  useEffect(() => {
    if (readings.has(content)) return;
    return readPage(content.text, (reading) => {
      readings.set(content, reading);
      startTransition(() => setLatest(reading));
    });
  }, [content]);
  return readings.get(content) ?? latest;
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
