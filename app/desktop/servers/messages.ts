import { z } from "zod";
import { Failure } from "../failure.ts";

/** What a server is asked, and the shape its answer has to have. */
export interface Question<T> {
  method: string;
  params: object;
  answer: z.ZodType<T>;
  /** Counted from when the server is ready. */
  limitMs: number;
}

/** Without a word about it, a server counts columns as the app does. */
export const initialized = z.object({
  capabilities: z.object({
    positionEncoding: z.literal("utf-16").optional(),
  }),
});

/** How rust-analyzer says what it is busy with. */
export const serverStatus = z.object({
  health: z.enum(["ok", "warning", "error"]),
  /** Whether it has loaded all it needs to answer. */
  quiescent: z.boolean(),
  message: z.string().nullish(),
});

/** Throws a failure that names the method, for an answer of another shape. */
export function readAnswer<T>(
  server: string,
  method: string,
  schema: z.ZodType<T>,
  answer: unknown,
): T {
  const read = schema.safeParse(answer);
  if (read.success) return read.data;
  const { path, message } = read.error.issues[0] as z.core.$ZodIssue;
  const place = path.join(".").slice(0, 100) || "the start";
  throw new Failure({
    category: "unavailable",
    message: `${server} answers ${method} in a way the app can't read, at ${place}: ${message.slice(0, 200)}. Install a newer version of the app or of ${server}.`,
  });
}
