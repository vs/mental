import type { Place } from "../../host/contract.ts";
import { hover } from "../servers/messages.ts";
import { converseAbout, type Navigation, uriOf } from "./asked.ts";

/** The signature and documentation of the name at a place, as plain text. */
export function signatureAt(
  { answerMs = 10_000, ...app }: Navigation & { answerMs?: number },
  place: Place,
): Promise<string | null> {
  return converseAbout(app, place, async ({ document, position }) => {
    return (server) => {
      server.open(document);
      return server.ask({
        method: "textDocument/hover",
        params: { textDocument: { uri: uriOf(document) }, position },
        answer: hover,
        limitMs: answerMs,
      });
    };
  });
}
