import { z } from "zod";

/** The bytes of a JSON file, to be piped into the schema of what it holds. */
export const jsonFile = z
  .instanceof(Uint8Array)
  .transform((bytes, context): unknown => {
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      return JSON.parse(text);
    } catch (error) {
      context.addIssue(String(error));
      return z.NEVER;
    }
  });
