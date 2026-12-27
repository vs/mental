import { z } from "zod";
import { events } from "../../host/contract.ts";

/** What the app has the process that watches folders do. */
export const command = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("follow"),
    /** Names the watch in every message about it, and no later one. */
    watch: z.int(),
    path: z.string(),
  }),
  z.strictObject({ kind: z.literal("stop"), watch: z.int() }),
]);

/**
 * What the process tells the app. Every `follow` is answered with `started` or
 * `ended`, and every `stop` with `stopped`. A watch that has started tells what
 * `changed` until it is stopped or has `ended`.
 */
export const told = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("started"), watch: z.int() }),
  z.strictObject({ kind: z.literal("stopped"), watch: z.int() }),
  z.strictObject({
    kind: z.literal("changed"),
    watch: z.int(),
    paths: z.array(z.string()),
  }),
  z.strictObject({
    kind: z.literal("ended"),
    watch: z.int(),
    error: events["files.unwatched"].shape.error,
  }),
]);

export type Command = z.infer<typeof command>;
export type Told = z.infer<typeof told>;
