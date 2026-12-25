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

const position = z.object({
  line: z.int().min(0),
  character: z.int().min(0),
});

const range = z.object({ start: position, end: position });

/** `null`, one place or several. It has links only for an app that takes them. */
export const locations = z.preprocess(
  (given) => (given === null ? [] : Array.isArray(given) ? given : [given]),
  z.array(z.object({ uri: z.string(), range })),
);

const documentSymbol = z.object({
  name: z.string(),
  kind: z.int(),
  /** All of it, with its body. */
  range,
  /** Where the name itself is. */
  selectionRange: range,
  get children() {
    return z.array(documentSymbol).optional();
  },
});

/** The tree that `SHOWS_TREES` asks for. */
export const documentSymbols = z
  .array(documentSymbol)
  .nullable()
  .transform((symbols) => symbols ?? []);

const workspaceSymbol = z.object({
  name: z.string(),
  kind: z.int(),
  containerName: z.string().nullish(),
  location: z.object({ uri: z.string(), range }),
});

/** What a server finds for a part of a name. */
export const workspaceSymbols = z
  .array(workspaceSymbol)
  .nullable()
  .transform((symbols) => symbols ?? []);

const said = z.union([
  z.string(),
  z.object({ value: z.string() }).transform(({ value }) => value),
]);

/** What is said about a name, in one text; `null` if there is nothing. */
export const hover = z
  .object({ contents: z.union([said, z.array(said)]) })
  .nullable()
  .transform((answer) => {
    const parts = [answer?.contents ?? []].flat().map((part) => part.trim());
    return parts.filter((part) => part !== "").join("\n\n") || null;
  });

export type Location = z.infer<typeof locations>[number];
export type Position = z.infer<typeof position>;
export type Range = z.infer<typeof range>;
export type WorkspaceSymbol = z.infer<typeof workspaceSymbol>;
export type DocumentSymbol = z.infer<typeof documentSymbol>;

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
