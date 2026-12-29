import { afterEach, expect, test, vi } from "vitest";
import { pageOf } from "../ui/state/markdown.ts";

afterEach(() => vi.unstubAllGlobals());

test("answers a text with its page", async () => {
  const listen = vi.fn();
  const answer = vi.fn();
  vi.stubGlobal("addEventListener", listen);
  vi.stubGlobal("postMessage", answer);
  await import("../ui/markdown-worker.ts");
  const [event, read] = listen.mock.lastCall as [
    string,
    (message: { data: string }) => void,
  ];
  expect(event).toBe("message");
  read({ data: "# One\n\ntwo" });
  expect(answer).toHaveBeenCalledExactlyOnceWith(pageOf("# One\n\ntwo"));
});
